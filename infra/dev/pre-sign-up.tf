# F-14: the sign-up allowlist. Cognito calls this function before it creates any
# user, including on a first federated sign-in. If the function fails or cannot
# be invoked, the user is not created. See infra/README.md.

locals {
  pre_sign_up_name = "openchat-dev-pre-sign-up"

  # allowed_sign_in_emails, plus any invited address (#234) not already in it.
  listed_emails = var.allowed_sign_in_emails == null ? [] : tolist(var.allowed_sign_in_emails)
  sign_in_emails = toset(concat(local.listed_emails, [
    for email in values(var.invited_users) : email
    if email != null && !contains([for listed in local.listed_emails : lower(listed)], lower(coalesce(email, "-")))
  ]))
}

data "archive_file" "pre_sign_up" {
  count = local.cognito_count

  type             = "zip"
  source_file      = "${path.module}/functions/pre-sign-up.mjs"
  output_path      = "${path.module}/.terraform/pre-sign-up.zip"
  output_file_mode = "0644"
}

# Created here so retention is bounded; the role cannot create log groups.
resource "aws_cloudwatch_log_group" "pre_sign_up" {
  count = local.cognito_count

  name              = "/aws/lambda/${local.pre_sign_up_name}"
  retention_in_days = 14
}

resource "aws_iam_role" "pre_sign_up" {
  count = local.cognito_count

  permissions_boundary = local.role_boundary_arn

  name = local.pre_sign_up_name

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
resource "aws_iam_role_policy" "pre_sign_up" {
  count = local.cognito_count

  name = "write-own-logs"
  role = aws_iam_role.pre_sign_up[0].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
      Resource = "${aws_cloudwatch_log_group.pre_sign_up[0].arn}:*"
    }]
  })
}

resource "aws_lambda_function" "pre_sign_up" {
  count = local.cognito_count

  function_name = local.pre_sign_up_name
  role          = aws_iam_role.pre_sign_up[0].arn
  runtime       = "nodejs24.x"
  handler       = "pre-sign-up.handler"
  architectures = ["arm64"]
  memory_size   = 128
  timeout       = 5 # Cognito waits no longer than this.

  filename         = data.archive_file.pre_sign_up[0].output_path
  source_code_hash = data.archive_file.pre_sign_up[0].output_base64sha256

  environment {
    variables = {
      ALLOWED_EMAILS = jsonencode(local.sign_in_emails)
    }
  }

  lifecycle {
    # The function denies everyone if the list is longer.
    precondition {
      condition     = nonsensitive(length(local.sign_in_emails) <= 10)
      error_message = "allowed_sign_in_emails and invited_users name more than 10 addresses."
    }
  }

  depends_on = [aws_iam_role_policy.pre_sign_up, aws_cloudwatch_log_group.pre_sign_up]
}

# Only this user pool, in this account, may invoke the function.
resource "aws_lambda_permission" "pre_sign_up" {
  count = local.cognito_count

  statement_id   = "cognito-pre-sign-up"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.pre_sign_up[0].function_name
  principal      = "cognito-idp.amazonaws.com"
  source_arn     = aws_cognito_user_pool.main[0].arn
  source_account = data.aws_caller_identity.current.account_id
}
