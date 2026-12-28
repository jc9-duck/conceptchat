# #150: an Amazon Bedrock AgentCore Gateway in front of the MCP servers in
# config/tools.json. Off by default (tools_enabled). Nothing in the app calls it
# yet: only the owner's check, npm run tools:check in src/api. Design and threat
# review: docs/mcp-tools-design.md. Costs: docs/cost.md.
#
# Do not add log delivery or exception_level: both can expose what was asked.

locals {
  # The committed servers, and your own, which Git ignores (npm run tools:add).
  tools_local_file = "${path.module}/../../config/tools.local.json"
  tools_config     = jsondecode(file("${path.module}/../../config/tools.json"))
  tools_local      = fileexists(local.tools_local_file) ? jsondecode(file(local.tools_local_file)).servers : []

  tools_count        = var.tools_enabled ? 1 : 0
  tools_servers      = { for server in concat(local.tools_config.servers, local.tools_local) : server.id => server if var.tools_enabled }
  tools_gateway_name = "openchat-dev-tools"
}

# What the Gateway acts as. It has no permissions: the servers need no sign-in.
resource "aws_iam_role" "tools_gateway" {
  count = local.tools_count

  name = local.tools_gateway_name

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "bedrock-agentcore.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = {
        StringEquals = {
          "aws:SourceAccount" = data.aws_caller_identity.current.account_id
        }
        # AWS adds a suffix to the name, known only after the Gateway exists.
        ArnLike = {
          "aws:SourceArn" = "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:gateway/${local.tools_gateway_name}-*"
        }
      }
    }]
  })
}

# Callers sign with IAM and need bedrock-agentcore:InvokeGateway. No role in
# this configuration has it yet.
resource "aws_bedrockagentcore_gateway" "tools" {
  count = local.tools_count

  name            = local.tools_gateway_name
  description     = "MCP servers for OpenChat tools"
  role_arn        = aws_iam_role.tools_gateway[0].arn
  authorizer_type = "AWS_IAM"
  protocol_type   = "MCP"

  protocol_configuration {
    mcp {
      # The version both servers answered with. No semantic search, which would
      # be charged for.
      supported_versions = ["2025-03-26"]
    }
  }
}

# One target for each server. No credential block means no authorization. The
# Gateway offers every tool a server has: the caller must keep to the ones in
# config/tools.json.
resource "aws_bedrockagentcore_gateway_target" "tools" {
  for_each = local.tools_servers

  gateway_identifier = aws_bedrockagentcore_gateway.tools[0].gateway_id
  name               = each.key

  target_configuration {
    mcp {
      mcp_server {
        endpoint = each.value.endpoint
      }
    }
  }
}
