# F-29: what the chat function needs beyond its route (api.tf): the usage count
# that caps spending, and permission to invoke the reviewed models.

locals {
  # Also read by the chat function and the web app. See config/README.md.
  models = jsondecode(file("${path.module}/../../config/models.json")).models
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
        # ConverseStream is authorized by this action. Only the catalog's models,
        # and no AWS Marketplace permission: none of them is sold through it.
        Effect   = "Allow"
        Action   = "bedrock:InvokeModelWithResponseStream"
        Resource = [for model in local.models : "arn:aws:bedrock:${var.aws_region}::foundation-model/${model.id}"]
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
