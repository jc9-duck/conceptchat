# F-29: what the chat function needs beyond its route (api.tf): the usage count
# that caps spending, and permission to invoke the reviewed models.

locals {
  # Also read by the chat function and the web app. See config/README.md.
  model_config = jsondecode(file("${path.module}/../../config/models.json"))
  models       = local.model_config.models

  # The catalog's models, and the families the daily check may discover (#162).
  # Chat and the check share this, so a model chat may not call never passes.
  model_arns = [for id in concat(
    [for model in local.models : model.id],
    [for family in local.model_config.discovery.families : "${family.prefix}*"],
  ) : "arn:aws:bedrock:${var.aws_region}::foundation-model/${id}"]
}

# One item per UTC day and month, holding a date and a number. Billed only per
# request and for storage; encrypted with a key that AWS owns, at no charge.
# Deleting the table, or an item, resets that count.
resource "aws_dynamodb_table" "chat_usage" {
  count = local.cognito_count

  name         = "openchat-dev-chat-usage"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "period"

  attribute {
    name = "period"
    type = "S"
  }

  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }
}

resource "aws_iam_role_policy" "chat" {
  count = local.cognito_count

  name = "invoke-model-and-count"
  role = aws_iam_role.api_function["chat"].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # ConverseStream is authorized by this action. Only the approved
        # open-weight models, and no AWS Marketplace permission, so nothing here
        # can subscribe to a model.
        Effect   = "Allow"
        Action   = "bedrock:InvokeModelWithResponseStream"
        Resource = local.model_arns
      },
      {
        # To allow a discovered model only while the last check offers it.
        Effect   = "Allow"
        Action   = "dynamodb:GetItem"
        Resource = aws_dynamodb_table.model_status[0].arn
      },
      {
        # A transaction of updates needs only this.
        Effect   = "Allow"
        Action   = "dynamodb:UpdateItem"
        Resource = aws_dynamodb_table.chat_usage[0].arn
      },
    ]
  })
}
