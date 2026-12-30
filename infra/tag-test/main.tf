# #234: a throwaway test. Does STS accept a session tag claim that a pre-token
# trigger adds to a Cognito ID token, and does the tag reach a KMS key policy,
# also when S3 calls KMS for the caller? Nothing here reads, names or changes a
# resource of infra/dev. Not part of infra/deploy.sh. See README.md.

variable "aws_region" {
  description = "Region for the test. Use the one the app is in."
  type        = string
  default     = "us-east-1"
}

variable "claim_form" {
  description = "string: one claim per tag, V1_0 trigger event. nested: the fallback, V2_0 event."
  type        = string
  default     = "string"

  validation {
    condition     = contains(["string", "nested"], var.claim_form)
    error_message = "claim_form is string or nested."
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project   = "openchat"
      Purpose   = "tag-test"
      ManagedBy = "opentofu"
    }
  }
}

data "aws_caller_identity" "current" {}

locals {
  name        = "openchat-tagtest"
  issuer_host = "cognito-idp.${var.aws_region}.amazonaws.com/${aws_cognito_user_pool.test.id}"

  # The value the key and the "listed" role ask for. The trigger gives it to
  # tagtest-a only.
  slot = "slot-a"
}

# ---------------------------------------------------------------------------
# The trigger. Its role may only write its own logs.
# ---------------------------------------------------------------------------

data "archive_file" "pre_token" {
  type             = "zip"
  source_file      = "${path.module}/pre-token-tag.mjs"
  output_path      = "${path.module}/.terraform/pre-token-tag.zip"
  output_file_mode = "0644"
}

resource "aws_cloudwatch_log_group" "pre_token" {
  name              = "/aws/lambda/${local.name}-pre-token"
  retention_in_days = 1
}

resource "aws_iam_role" "pre_token" {
  name = "${local.name}-pre-token"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "pre_token" {
  name = "write-own-logs"
  role = aws_iam_role.pre_token.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
      Resource = "${aws_cloudwatch_log_group.pre_token.arn}:*"
    }]
  })
}

resource "aws_lambda_function" "pre_token" {
  function_name = "${local.name}-pre-token"
  role          = aws_iam_role.pre_token.arn
  runtime       = "nodejs24.x"
  handler       = "pre-token-tag.handler"
  architectures = ["arm64"]
  memory_size   = 128
  timeout       = 5

  filename         = data.archive_file.pre_token.output_path
  source_code_hash = data.archive_file.pre_token.output_base64sha256

  depends_on = [aws_iam_role_policy.pre_token, aws_cloudwatch_log_group.pre_token]
}

resource "aws_lambda_permission" "pre_token" {
  statement_id   = "cognito-pre-token"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.pre_token.function_name
  principal      = "cognito-idp.amazonaws.com"
  source_arn     = aws_cognito_user_pool.test.arn
  source_account = data.aws_caller_identity.current.account_id
}

# ---------------------------------------------------------------------------
# A second user pool: no domain, no Google, no self sign-up. Only someone with
# AWS credentials for this account can create a user in it or sign one in.
# ---------------------------------------------------------------------------

resource "aws_cognito_user_pool" "test" {
  name           = local.name
  user_pool_tier = "ESSENTIALS" # As the real pool; needed for V2_0 events.

  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  lambda_config {
    pre_token_generation_config {
      lambda_arn     = aws_lambda_function.pre_token.arn
      lambda_version = var.claim_form == "nested" ? "V2_0" : "V1_0"
    }
  }
}

resource "aws_cognito_user_pool_client" "test" {
  name            = local.name
  user_pool_id    = aws_cognito_user_pool.test.id
  generate_secret = false

  explicit_auth_flows = ["ALLOW_ADMIN_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]
}

resource "aws_iam_openid_connect_provider" "test" {
  url            = "https://${local.issuer_host}"
  client_id_list = [aws_cognito_user_pool_client.test.id]
}

# ---------------------------------------------------------------------------
# Three roles a test token can ask for. They differ only in the trust policy.
# ---------------------------------------------------------------------------

locals {
  trust = {
    # Tags allowed, none required: the key policy does the deciding.
    session = {
      actions   = ["sts:AssumeRoleWithWebIdentity", "sts:TagSession"]
      condition = {}
    }
    # Only a token tagged with the slot, as option D's trust policy would be.
    listed = {
      actions   = ["sts:AssumeRoleWithWebIdentity", "sts:TagSession"]
      condition = { "aws:RequestTag/openchat_slot" = local.slot }
    }
    # Like the real data role today. A tagged token should be refused.
    no-tagsession = {
      actions   = ["sts:AssumeRoleWithWebIdentity"]
      condition = {}
    }
  }
}

resource "aws_iam_role" "test" {
  for_each = local.trust

  name = "${local.name}-${each.key}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = aws_iam_openid_connect_provider.test.arn }
      Action    = each.value.actions
      Condition = {
        StringEquals = merge(
          { "${local.issuer_host}:aud" = aws_cognito_user_pool_client.test.id },
          each.value.condition,
        )
      }
    }]
  })
}

# Every tag, right, wrong or missing, gets the same S3 access, so that only the
# key can make the difference. No KMS statement: the key's policy grants the role.
resource "aws_iam_role_policy" "session" {
  name = "test-objects"
  role = aws_iam_role.test["session"].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["s3:PutObject", "s3:GetObject"]
      Resource = "${aws_s3_bucket.test.arn}/*"
    }]
  })
}

# ---------------------------------------------------------------------------
# The key: about USD 1 a month, billed by the hour, until deletion is
# scheduled. tofu destroy schedules it with the shortest wait, 7 days.
# ---------------------------------------------------------------------------

resource "aws_kms_key" "test" {
  description             = "OpenChat tag test - delete after use"
  deletion_window_in_days = 7

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "Administer"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action = [
          "kms:DescribeKey",
          "kms:GetKeyPolicy",
          "kms:PutKeyPolicy",
          "kms:GetKeyRotationStatus",
          "kms:ListResourceTags",
          "kms:TagResource",
          "kms:UntagResource",
          "kms:UpdateKeyDescription",
          "kms:ScheduleKeyDeletion",
          "kms:CancelKeyDeletion",
        ]
        Resource = "*"
      },
      {
        Sid       = "TaggedSessionOnly"
        Effect    = "Allow"
        Principal = { AWS = aws_iam_role.test["session"].arn }
        Action    = ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey", "kms:DescribeKey"]
        Resource  = "*"
        Condition = {
          StringEquals = { "aws:PrincipalTag/openchat_slot" = local.slot }
        }
      },
    ]
  })
}

# ---------------------------------------------------------------------------
# A bucket for made-up text, so that S3 calls KMS for the caller. No Bucket Key,
# as for saved conversations: each object makes its own KMS call.
# ---------------------------------------------------------------------------

resource "aws_s3_bucket" "test" {
  bucket_prefix = "${local.name}-"
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "test" {
  bucket = aws_s3_bucket.test.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_policy" "test" {
  bucket = aws_s3_bucket.test.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.test.arn, "${aws_s3_bucket.test.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })

  depends_on = [aws_s3_bucket_public_access_block.test]
}

# Public identifiers only, for run.sh.
output "test" {
  value = {
    region     = var.aws_region
    claim_form = var.claim_form
    pool_id    = aws_cognito_user_pool.test.id
    client_id  = aws_cognito_user_pool_client.test.id
    bucket     = aws_s3_bucket.test.bucket
    key_arn    = aws_kms_key.test.arn
    roles      = { for name, role in aws_iam_role.test : name => role.arn }
  }
}
