# #234: adds the session tag claim to an invited user's ID token, so that they
# can save at their first sign-in. It is attached to the pool (cognito.tf) only
# while a slot needs it. See docs/automatic-user-setup-design.md.

locals {
  pre_token_name = "openchat-dev-pre-token"
}

data "archive_file" "pre_token" {
  count = local.cognito_count

  type             = "zip"
  source_file      = "${path.module}/functions/pre-token.mjs"
  output_path      = "${path.module}/.terraform/pre-token.zip"
  output_file_mode = "0644"
}

resource "aws_cloudwatch_log_group" "pre_token" {
  count = local.cognito_count

  name              = "/aws/lambda/${local.pre_token_name}"
  retention_in_days = 14
}

resource "aws_iam_role" "pre_token" {
  count = local.cognito_count

  permissions_boundary = local.role_boundary_arn

  name = local.pre_token_name

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

# Writing its own logs is all the function may do.
resource "aws_iam_role_policy" "pre_token" {
  count = local.cognito_count

  name = "write-own-logs"
  role = aws_iam_role.pre_token[0].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
      Resource = "${aws_cloudwatch_log_group.pre_token[0].arn}:*"
    }]
  })
}

resource "aws_lambda_function" "pre_token" {
  count = local.cognito_count

  function_name = local.pre_token_name
  role          = aws_iam_role.pre_token[0].arn
  runtime       = "nodejs24.x"
  handler       = "pre-token.handler"
  architectures = ["arm64"]
  memory_size   = 128
  timeout       = 5 # Cognito waits no longer than this.

  filename         = data.archive_file.pre_token[0].output_path
  source_code_hash = data.archive_file.pre_token[0].output_base64sha256

  environment {
    variables = {
      INVITED_USERS = jsonencode({ for slot in local.tag_slots : slot => local.invited[slot] })
      MAPPED_SUBS   = jsonencode(values(local.conversation_subs))
    }
  }

  depends_on = [aws_iam_role_policy.pre_token, aws_cloudwatch_log_group.pre_token]
}

# Only this user pool, in this account, may invoke the function.
resource "aws_lambda_permission" "pre_token" {
  count = local.cognito_count

  statement_id   = "cognito-pre-token"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.pre_token[0].function_name
  principal      = "cognito-idp.amazonaws.com"
  source_arn     = aws_cognito_user_pool.main[0].arn
  source_account = data.aws_caller_identity.current.account_id
}
