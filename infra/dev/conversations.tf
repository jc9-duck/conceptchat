# F-19 to F-25 (#139): saved conversations. Nothing here is used unless a user
# chooses to save. See docs/adr/0001-zero-data-retention.md and infra/README.md.
#
# One role reaches the data, and only the signed-in user can unlock it: the
# function passes that user's ID token to STS, which verifies it. The role's
# policy and each key's policy then allow only that token's sub. The function's
# own role reaches no data at all.

locals {
  # Without "https://". IAM names token claims "<this>:sub" and "<this>:aud".
  issuer_host = var.enable_cognito ? "cognito-idp.${var.aws_region}.amazonaws.com/${aws_cognito_user_pool.main[0].id}" : ""

  # #234: invited slot => address. Slot names are not personal data; the
  # addresses are, so only the names lose the sensitive mark.
  invited       = var.enable_cognito ? var.invited_users : {}
  invited_slots = nonsensitive(toset(keys(local.invited)))
  # Slots that still have an address. A null one belongs to a removed person.
  invited_listed = nonsensitive(toset([for slot, email in local.invited : slot if email != null]))

  # An invited slot needs no conversation_users entry.
  conversation_slots = {
    for slot in setunion(keys(var.conversation_users), local.invited_slots) : slot => {
      sub         = try(var.conversation_users[slot].sub, null)
      kms_key_arn = try(var.conversation_users[slot].kms_key_arn, null)
    } if var.enable_cognito
  }

  # Slots whose key is checked against the tag in the sign-in token: invited,
  # not yet pinned to a sub, and with a key from here.
  tag_slots = toset([
    for slot in local.invited_listed : slot
    if local.conversation_slots[slot].sub == null && local.conversation_slots[slot].kms_key_arn == null
  ])

  # Slot => sub, for users who have signed in and been mapped.
  conversation_subs = { for slot, user in local.conversation_slots : slot => user.sub if user.sub != null }

  # A slot gets a key from here unless it brings its own.
  conversation_own_keys = toset([for slot, user in local.conversation_slots : slot if user.kms_key_arn == null])

  conversation_key_arns = {
    for slot, user in local.conversation_slots :
    slot => user.kms_key_arn != null ? user.kms_key_arn : aws_kms_key.conversation[slot].arn
  }

  conversation_external_keys = [for user in values(local.conversation_slots) : user.kms_key_arn if user.kms_key_arn != null]

  # The browser adds the ID token in X-Id-Token. Memories (#165) and projects
  # (#284) are served by the same function.
  conversation_paths = {
    conversations = ["GET"]
    conversation  = ["GET", "PUT", "DELETE"]
    memories      = ["GET", "DELETE"]
    memory        = ["PUT", "DELETE"]
    instructions  = ["GET", "PUT", "DELETE"]
    projects      = ["GET"]
    project       = ["PUT", "DELETE"]
  }

  # What each is called under the API root.
  conversation_urls = {
    conversations = "conversations"
    conversation  = "conversations/*"
    memories      = "memories"
    memory        = "memories/*"
    instructions  = "instructions"
    projects      = "projects"
    project       = "projects/*"
  }

  # For the chat function too, which reads memories with the user's session.
  user_data_environment = var.enable_cognito ? {
    TABLE            = aws_dynamodb_table.conversations[0].name
    DATA_ROLE_ARN    = aws_iam_role.conversation_data[0].arn
    USER_KEYS        = jsonencode({ for slot, sub in local.conversation_subs : sub => local.conversation_key_arns[slot] })
    MAX_MEMORIES     = tostring(var.memory_max_count)
    MAX_MEMORY_CHARS = tostring(var.memory_max_chars)

    INSTRUCTION_MAX_CHARS = tostring(var.instruction_max_chars)
  } : {}

  # #234: which key each invited slot's tag means. Absent with nobody invited.
  slot_keys_environment = length(local.tag_slots) > 0 ? {
    SLOT_KEYS = jsonencode({ for slot in local.tag_slots : slot => local.conversation_key_arns[slot] })
  } : {}

  conversation_resources = {
    for pair in setproduct(keys(local.apis), keys(local.conversation_paths)) :
    "${pair[0]}/${pair[1]}" => { api = pair[0], path = pair[1] }
  }

  conversation_methods = merge([
    for key, resource in local.conversation_resources : {
      for method in local.conversation_paths[resource.path] :
      "${key}/${method}" => merge(resource, { resource = key, method = method })
    }
  ]...)

  conversation_data_role = one(aws_iam_role.conversation_data[*].arn)
}

# ---------------------------------------------------------------------------
# The role a signed-in user unlocks
# ---------------------------------------------------------------------------

resource "aws_iam_openid_connect_provider" "cognito" {
  count = local.cognito_count

  url            = "https://${local.issuer_host}"
  client_id_list = [aws_cognito_user_pool_client.web[0].id]
}

resource "aws_iam_role" "conversation_data" {
  count = local.cognito_count

  permissions_boundary = local.role_boundary_arn

  name                 = "openchat-dev-conversations-user"
  max_session_duration = 3600

  # Only an ID token from this app, for a mapped user. With nobody mapped, the
  # placeholder matches no sub.
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([{
      Effect    = "Allow"
      Principal = { Federated = aws_iam_openid_connect_provider.cognito[0].arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "${local.issuer_host}:aud" = aws_cognito_user_pool_client.web[0].id
          "${local.issuer_host}:sub" = length(local.conversation_subs) > 0 ? values(local.conversation_subs) : ["unmapped"]
        }
      }
      }],
      # #234: or an ID token tagged with an invited slot. What the session may
      # reach is still limited to its own sub by the role's policy below.
      length(local.tag_slots) == 0 ? [] : [{
        Effect    = "Allow"
        Principal = { Federated = aws_iam_openid_connect_provider.cognito[0].arn }
        Action    = ["sts:AssumeRoleWithWebIdentity", "sts:TagSession"]
        Condition = {
          StringEquals = {
            "${local.issuer_host}:aud"     = aws_cognito_user_pool_client.web[0].id
            "aws:RequestTag/openchat_slot" = sort(local.tag_slots)
          }
        }
      }]
    )
  })
}

# "$${...:sub}" reaches IAM as a variable, filled in from the session's token.
resource "aws_iam_role_policy" "conversation_data" {
  count = local.cognito_count

  name = "own-conversations-only"
  role = aws_iam_role.conversation_data[0].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Effect = "Allow"
        Action = [
          "s3:PutObject",
          "s3:GetObject",
          "s3:GetObjectVersion",
          "s3:DeleteObjectVersion",
          "s3:BypassGovernanceRetention",
        ]
        Resource = "${aws_s3_bucket.conversations[0].arn}/users/$${${local.issuer_host}:sub}/*"
      },
      {
        Effect   = "Allow"
        Action   = "s3:ListBucketVersions"
        Resource = aws_s3_bucket.conversations[0].arn
        Condition = {
          StringLike = { "s3:prefix" = "users/$${${local.issuer_host}:sub}/*" }
        }
      },
      {
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
          "dynamodb:DeleteItem",
          "dynamodb:Query",
        ]
        Resource = aws_dynamodb_table.conversations[0].arn
        Condition = {
          "ForAllValues:StringEquals" = { "dynamodb:LeadingKeys" = "$${${local.issuer_host}:sub}" }
        }
      },
      ],
      # A key in this account needs no statement here: its own policy grants the
      # role. A key in another account needs both.
      length(local.conversation_external_keys) == 0 ? [] : [{
        Effect   = "Allow"
        Action   = ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey"]
        Resource = local.conversation_external_keys
      }]
    )
  })
}

# ---------------------------------------------------------------------------
# One key per user
# ---------------------------------------------------------------------------

resource "aws_kms_key" "conversation" {
  for_each = local.conversation_own_keys

  description             = "OpenChat dev saved conversations - ${each.key}"
  enable_key_rotation     = true
  deletion_window_in_days = 30

  # Administration and use are separate. The account may manage the key but not
  # encrypt, decrypt, or create grants. Use is for the data role, and only in a
  # session whose sub is this key's owner. An unmapped key has no user at all.
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([{
      Sid       = "Administer"
      Effect    = "Allow"
      Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
      Action = [
        "kms:DescribeKey",
        "kms:GetKeyPolicy",
        "kms:PutKeyPolicy",
        "kms:ListKeyPolicies",
        "kms:GetKeyRotationStatus",
        "kms:ListKeyRotations",
        "kms:EnableKeyRotation",
        "kms:DisableKeyRotation",
        "kms:EnableKey",
        "kms:DisableKey",
        "kms:UpdateKeyDescription",
        "kms:ListResourceTags",
        "kms:TagResource",
        "kms:UntagResource",
        "kms:ListGrants",
        "kms:RevokeGrant",
        "kms:CreateAlias",
        "kms:UpdateAlias",
        "kms:DeleteAlias",
        "kms:ScheduleKeyDeletion",
        "kms:CancelKeyDeletion",
      ]
      Resource = "*"
      }],
      contains(keys(local.conversation_subs), each.key) ? [{
        Sid       = "OwnerSessionOnly"
        Effect    = "Allow"
        Principal = { AWS = aws_iam_role.conversation_data[0].arn }
        Action    = ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey", "kms:DescribeKey"]
        Resource  = "*"
        Condition = {
          StringEquals = { "${local.issuer_host}:sub" = local.conversation_subs[each.key] }
        }
      }] : [],
      # #234: an invited slot not yet pinned to a sub. Only a session that
      # carries this slot's tag, which the pre-token function sets.
      contains(local.tag_slots, each.key) ? [{
        Sid       = "InvitedSlotSessionOnly"
        Effect    = "Allow"
        Principal = { AWS = aws_iam_role.conversation_data[0].arn }
        Action    = ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey", "kms:DescribeKey"]
        Resource  = "*"
        Condition = {
          StringEquals = { "aws:PrincipalTag/openchat_slot" = each.key }
        }
      }] : []
    )
  })

  # Deleting a key makes everything it encrypted unreadable for good.
  lifecycle {
    prevent_destroy = true

    # #234: every key costs money each month, used or not.
    precondition {
      condition     = length(local.conversation_own_keys) <= var.max_user_keys
      error_message = "conversation_users and invited_users name more slots than max_user_keys allows (see docs/cost.md)."
    }
  }
}

# #234: remembers the first address of each invited slot, so that a used slot,
# and its key, is never given to someone else. Removing a person keeps the line
# in invited_users with a null address. See infra/README.md.
resource "terraform_data" "invited_slot" {
  for_each = local.invited_slots

  input = local.invited[each.key] == null ? null : sha256(lower(local.invited[each.key]))

  lifecycle {
    ignore_changes  = [input]
    prevent_destroy = true

    postcondition {
      condition = nonsensitive(
        self.output == null || local.invited[each.key] == null ? true : self.output == sha256(lower(local.invited[each.key]))
      )
      error_message = "This invited_users slot belonged to another address. Use a new slot name (see infra/README.md)."
    }
  }
}

resource "aws_kms_alias" "conversation" {
  for_each = local.conversation_own_keys

  name          = "alias/openchat-dev-${each.key}"
  target_key_id = aws_kms_key.conversation[each.key].key_id
}

# ---------------------------------------------------------------------------
# Documents: versioned, locked, and written only by a user's session
# ---------------------------------------------------------------------------

resource "aws_s3_bucket" "conversations" {
  count = local.cognito_count

  bucket_prefix       = "openchat-dev-conversations-"
  object_lock_enabled = true

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_versioning" "conversations" {
  count = local.cognito_count

  bucket = aws_s3_bucket.conversations[0].id

  versioning_configuration {
    status = "Enabled"
  }
}

# Removes the parts of uploads that were started and never finished, which are
# billed but do not show as objects. It has no expiry action, so it removes no
# saved object or version.
resource "aws_s3_bucket_lifecycle_configuration" "conversations" {
  count = local.cognito_count

  bucket = aws_s3_bucket.conversations[0].id

  rule {
    id     = "abort-unfinished-uploads"
    status = "Enabled"

    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  depends_on = [aws_s3_bucket_versioning.conversations]
}

# Governance mode: a version cannot be removed before the lock expires except
# with s3:BypassGovernanceRetention, which the bucket policy leaves to users.
resource "aws_s3_bucket_object_lock_configuration" "conversations" {
  count = local.cognito_count

  bucket = aws_s3_bucket.conversations[0].id

  rule {
    default_retention {
      mode = "GOVERNANCE"
      days = var.conversation_lock_days
    }
  }

  depends_on = [aws_s3_bucket_versioning.conversations]
}

resource "aws_s3_bucket_public_access_block" "conversations" {
  count = local.cognito_count

  bucket = aws_s3_bucket.conversations[0].id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "conversations" {
  count = local.cognito_count

  bucket = aws_s3_bucket.conversations[0].id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

# The default is only a backstop: the policy requires every write to name the
# owner's key. No Bucket Key, so each KMS use is tied to one object.
resource "aws_s3_bucket_server_side_encryption_configuration" "conversations" {
  count = local.cognito_count

  bucket = aws_s3_bucket.conversations[0].id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }

    blocked_encryption_types = ["SSE-C"]
  }
}

resource "aws_s3_bucket_policy" "conversations" {
  count = local.cognito_count

  bucket = aws_s3_bucket.conversations[0].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat(
      [{
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.conversations[0].arn, "${aws_s3_bucket.conversations[0].arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
        },
        {
          Sid       = "DenyWithoutKms"
          Effect    = "Deny"
          Principal = "*"
          Action    = "s3:PutObject"
          Resource  = "${aws_s3_bucket.conversations[0].arn}/*"
          Condition = { StringNotEquals = { "s3:x-amz-server-side-encryption" = "aws:kms" } }
      }],
      # A write into a user's folder must use that user's key.
      [for slot, sub in local.conversation_subs : {
        Sid       = "DenyOtherKey${replace(slot, "-", "")}"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.conversations[0].arn}/users/${sub}/*"
        Condition = { ArnNotEquals = { "s3:x-amz-server-side-encryption-aws-kms-key-id" = local.conversation_key_arns[slot] } }
      }],
      # #234: the same for an invited slot, by its session tag.
      [for slot in sort(local.tag_slots) : {
        Sid       = "DenyOtherKeyInvited${replace(slot, "-", "")}"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.conversations[0].arn}/*"
        Condition = {
          StringEquals = { "aws:PrincipalTag/openchat_slot" = slot }
          ArnNotEquals = { "s3:x-amz-server-side-encryption-aws-kms-key-id" = local.conversation_key_arns[slot] }
        }
      }],
      # Nobody else may write or remove, account administrators included.
      # Teardown removes this statement: see infra/README.md.
      var.conversation_teardown ? [] : [{
        Sid       = "DenyChangesExceptByUsers"
        Effect    = "Deny"
        Principal = "*"
        Action = [
          "s3:PutObject",
          "s3:DeleteObject",
          "s3:DeleteObjectVersion",
          "s3:BypassGovernanceRetention",
          "s3:PutObjectRetention",
          "s3:PutObjectLegalHold",
        ]
        Resource  = "${aws_s3_bucket.conversations[0].arn}/*"
        Condition = { ArnNotEquals = { "aws:PrincipalArn" = local.conversation_data_role } }
      }]
    )
  })

  depends_on = [aws_s3_bucket_public_access_block.conversations]
}

# ---------------------------------------------------------------------------
# Entries: one per saved conversation. Encrypted with a key AWS owns; the title
# is also encrypted with the user's key. No point-in-time recovery, so that a
# delete is final.
# ---------------------------------------------------------------------------

resource "aws_dynamodb_table" "conversations" {
  count = local.cognito_count

  name                        = "openchat-dev-conversations"
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "sub"
  range_key                   = "id"
  deletion_protection_enabled = !var.conversation_teardown

  attribute {
    name = "sub"
    type = "S"
  }

  attribute {
    name = "id"
    type = "S"
  }

  point_in_time_recovery {
    enabled = false
  }
}

resource "aws_dynamodb_resource_policy" "conversations" {
  count = var.conversation_teardown ? 0 : local.cognito_count

  resource_arn = aws_dynamodb_table.conversations[0].arn

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyWritesExceptByUsers"
      Effect    = "Deny"
      Principal = "*"
      Action = [
        "dynamodb:PutItem",
        "dynamodb:UpdateItem",
        "dynamodb:DeleteItem",
        "dynamodb:BatchWriteItem",
        "dynamodb:PartiQLInsert",
        "dynamodb:PartiQLUpdate",
        "dynamodb:PartiQLDelete",
      ]
      Resource  = aws_dynamodb_table.conversations[0].arn
      Condition = { ArnNotEquals = { "aws:PrincipalArn" = local.conversation_data_role } }
    }]
  })
}

# ---------------------------------------------------------------------------
# Memory (#165): items in the table above. Their signing key, which a user's
# session cannot read, is in the state and in two functions' settings, like the
# tools key. Replacing it leaves every saved memory unverified.
# ---------------------------------------------------------------------------

resource "random_password" "memory_signing_key" {
  count = local.cognito_count

  length  = 64
  special = false
}

# ---------------------------------------------------------------------------
# Function: its own role may only write its logs
# ---------------------------------------------------------------------------

data "archive_file" "conversations" {
  count = local.cognito_count

  type             = "zip"
  source_file      = "${path.module}/../../src/api/dist/conversations/index.mjs"
  output_path      = "${path.module}/.terraform/api-conversations.zip"
  output_file_mode = "0644"
}

resource "aws_cloudwatch_log_group" "conversations" {
  count = local.cognito_count

  name              = "/aws/lambda/openchat-dev-api-conversations"
  retention_in_days = 14
}

resource "aws_iam_role" "conversations_function" {
  count = local.cognito_count

  permissions_boundary = local.role_boundary_arn

  name = "openchat-dev-api-conversations"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "conversations_function" {
  count = local.cognito_count

  name = "write-own-logs"
  role = aws_iam_role.conversations_function[0].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
      Resource = "${aws_cloudwatch_log_group.conversations[0].arn}:*"
    }]
  })
}

resource "aws_lambda_function" "conversations" {
  count = local.cognito_count

  function_name = "openchat-dev-api-conversations"
  role          = aws_iam_role.conversations_function[0].arn
  runtime       = "nodejs24.x"
  handler       = "index.handler"
  architectures = ["arm64"]
  memory_size   = 512
  timeout       = 20

  filename         = data.archive_file.conversations[0].output_path
  source_code_hash = data.archive_file.conversations[0].output_base64sha256

  environment {
    variables = merge(local.user_data_environment, local.slot_keys_environment, {
      CLIENT_ID          = aws_cognito_user_pool_client.web[0].id
      BUCKET             = aws_s3_bucket.conversations[0].bucket
      MAX_CONVERSATIONS  = tostring(var.conversation_max_count)
      MAX_MESSAGES       = tostring(var.conversation_max_messages)
      MAX_BYTES          = tostring(var.conversation_max_bytes)
      MAX_VERSIONS       = tostring(var.conversation_max_versions)
      MEMORY_SIGNING_KEY = random_password.memory_signing_key[0].result
      MAX_PROJECTS       = tostring(var.project_max_count)
    })
  }

  depends_on = [aws_iam_role_policy.conversations_function, aws_cloudwatch_log_group.conversations]
}

resource "aws_lambda_permission" "conversations" {
  for_each = local.conversation_methods

  statement_id   = "apigateway-${each.value.api}-${each.value.path}-${each.value.method}"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.conversations[0].function_name
  principal      = "apigateway.amazonaws.com"
  source_arn     = "${aws_api_gateway_rest_api.main[each.value.api].execution_arn}/${local.api_stage}/${each.value.method}/${local.conversation_urls[each.value.path]}"
  source_account = data.aws_caller_identity.current.account_id
}

# ---------------------------------------------------------------------------
# Routes, on both APIs: /conversations, /memories, /projects, and /{id} under each
# ---------------------------------------------------------------------------

resource "aws_api_gateway_resource" "conversations" {
  for_each = local.apis

  rest_api_id = aws_api_gateway_rest_api.main[each.key].id
  parent_id   = aws_api_gateway_rest_api.main[each.key].root_resource_id
  path_part   = "conversations"
}

resource "aws_api_gateway_resource" "conversation" {
  for_each = local.apis

  rest_api_id = aws_api_gateway_rest_api.main[each.key].id
  parent_id   = aws_api_gateway_resource.conversations[each.key].id
  path_part   = "{id}"
}

resource "aws_api_gateway_resource" "memories" {
  for_each = local.apis

  rest_api_id = aws_api_gateway_rest_api.main[each.key].id
  parent_id   = aws_api_gateway_rest_api.main[each.key].root_resource_id
  path_part   = "memories"
}

resource "aws_api_gateway_resource" "memory" {
  for_each = local.apis

  rest_api_id = aws_api_gateway_rest_api.main[each.key].id
  parent_id   = aws_api_gateway_resource.memories[each.key].id
  path_part   = "{id}"
}

# Custom instructions (#285): one per user, so there is no /{id}.
resource "aws_api_gateway_resource" "instructions" {
  for_each = local.apis

  rest_api_id = aws_api_gateway_rest_api.main[each.key].id
  parent_id   = aws_api_gateway_rest_api.main[each.key].root_resource_id
  path_part   = "instructions"
}

resource "aws_api_gateway_resource" "projects" {
  for_each = local.apis

  rest_api_id = aws_api_gateway_rest_api.main[each.key].id
  parent_id   = aws_api_gateway_rest_api.main[each.key].root_resource_id
  path_part   = "projects"
}

resource "aws_api_gateway_resource" "project" {
  for_each = local.apis

  rest_api_id = aws_api_gateway_rest_api.main[each.key].id
  parent_id   = aws_api_gateway_resource.projects[each.key].id
  path_part   = "{id}"
}

locals {
  conversation_resource_ids = merge(
    { for api, resource in aws_api_gateway_resource.conversations : "${api}/conversations" => resource.id },
    { for api, resource in aws_api_gateway_resource.conversation : "${api}/conversation" => resource.id },
    { for api, resource in aws_api_gateway_resource.memories : "${api}/memories" => resource.id },
    { for api, resource in aws_api_gateway_resource.memory : "${api}/memory" => resource.id },
    { for api, resource in aws_api_gateway_resource.instructions : "${api}/instructions" => resource.id },
    { for api, resource in aws_api_gateway_resource.projects : "${api}/projects" => resource.id },
    { for api, resource in aws_api_gateway_resource.project : "${api}/project" => resource.id },
  )
}

resource "aws_api_gateway_method" "conversations" {
  for_each = local.conversation_methods

  rest_api_id          = aws_api_gateway_rest_api.main[each.value.api].id
  resource_id          = local.conversation_resource_ids[each.value.resource]
  http_method          = each.value.method
  authorization        = "COGNITO_USER_POOLS"
  authorizer_id        = aws_api_gateway_authorizer.cognito[each.value.api].id
  authorization_scopes = ["openid"]
}

resource "aws_api_gateway_integration" "conversations" {
  for_each = local.conversation_methods

  rest_api_id             = aws_api_gateway_rest_api.main[each.value.api].id
  resource_id             = local.conversation_resource_ids[each.value.resource]
  http_method             = aws_api_gateway_method.conversations[each.key].http_method
  type                    = "AWS_PROXY"
  integration_http_method = "POST"
  uri                     = aws_lambda_function.conversations[0].invoke_arn
}

resource "aws_api_gateway_method" "conversations_options" {
  for_each = local.conversation_resources

  rest_api_id   = aws_api_gateway_rest_api.main[each.value.api].id
  resource_id   = local.conversation_resource_ids[each.key]
  http_method   = "OPTIONS"
  authorization = "NONE"
}

resource "aws_api_gateway_integration" "conversations_options" {
  for_each = local.conversation_resources

  rest_api_id = aws_api_gateway_rest_api.main[each.value.api].id
  resource_id = local.conversation_resource_ids[each.key]
  http_method = aws_api_gateway_method.conversations_options[each.key].http_method
  type        = "MOCK"

  request_templates = {
    "application/json" = jsonencode({ statusCode = 200 })
  }
}

resource "aws_api_gateway_method_response" "conversations_options" {
  for_each = local.conversation_resources

  rest_api_id = aws_api_gateway_rest_api.main[each.value.api].id
  resource_id = local.conversation_resource_ids[each.key]
  http_method = aws_api_gateway_method.conversations_options[each.key].http_method
  status_code = "200"

  response_parameters = merge({
    "method.response.header.Access-Control-Allow-Headers" = true
    "method.response.header.Access-Control-Allow-Methods" = true
    "method.response.header.Access-Control-Allow-Origin"  = true
    "method.response.header.Access-Control-Max-Age"       = true
  }, { for name, value in local.api_security_headers : "method.response.header.${name}" => true })
}

resource "aws_api_gateway_integration_response" "conversations_options" {
  for_each = local.conversation_resources

  rest_api_id = aws_api_gateway_rest_api.main[each.value.api].id
  resource_id = local.conversation_resource_ids[each.key]
  http_method = aws_api_gateway_method.conversations_options[each.key].http_method
  status_code = aws_api_gateway_method_response.conversations_options[each.key].status_code

  response_parameters = merge({
    "method.response.header.Access-Control-Allow-Headers" = "'Authorization,Content-Type,X-Id-Token'"
    "method.response.header.Access-Control-Allow-Methods" = "'${join(",", local.conversation_paths[each.value.path])},OPTIONS'"
    "method.response.header.Access-Control-Allow-Origin"  = "'${local.api_origins[each.value.api]}'"
    "method.response.header.Access-Control-Max-Age"       = "'${local.preflight_max_age}'"
  }, { for name, value in local.api_security_headers : "method.response.header.${name}" => "'${value}'" })

  depends_on = [aws_api_gateway_integration.conversations_options]
}
