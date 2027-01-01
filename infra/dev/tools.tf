# #150: an Amazon Bedrock AgentCore Gateway in front of the MCP servers in
# config/tools.json. Off by default (tools_enabled). The chat function calls it
# for a request that turns a server on; so can the owner's check, npm run tools:check in src/api. Design and threat
# review: docs/mcp-tools-design.md. Costs: docs/cost.md.
#
# #241: the same Gateway also holds AWS's Web Search connector, behind its own
# switch (web_search_enabled, off by default). Chat searches with it, once the
# user approves each query (#242). Design: docs/web-search-design.md.
#
# Do not add log delivery or exception_level: both can expose what was asked.

locals {
  # The committed servers, and your own, which Git ignores (npm run tools:add).
  tools_local_file = "${path.module}/../../config/tools.local.json"
  tools_config     = jsondecode(file("${path.module}/../../config/tools.json"))
  tools_local      = fileexists(local.tools_local_file) ? jsondecode(file(local.tools_local_file)).servers : []

  # The Gateway and its role are needed by either switch.
  tools_count        = var.tools_enabled || var.web_search_enabled ? 1 : 0
  web_search_count   = var.web_search_enabled ? 1 : 0
  tools_servers      = { for server in concat(local.tools_config.servers, local.tools_local) : server.id => server if var.tools_enabled }
  tools_gateway_name = "openchat-dev-tools"

  # AWS owns the search tool: the account in its ARN is the word "aws".
  web_search_tool_arn = "arn:aws:bedrock-agentcore:${var.aws_region}:aws:tool/web-search.v1"
  # Where AWS offers the connector version below.
  web_search_regions = [
    "us-east-1", "us-east-2", "us-west-2", "eu-central-1", "eu-west-1",
    "ap-southeast-1", "ap-southeast-2", "ap-northeast-1",
  ]
}

# What the Gateway acts as. The MCP servers need no sign-in, so its only
# permission is for web search, when that is on.
resource "aws_iam_role" "tools_gateway" {
  count = local.tools_count

  permissions_boundary = local.role_boundary_arn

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

# Callers sign with IAM and need bedrock-agentcore:InvokeGateway. In this
# configuration only the chat function has it.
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

  # The API's code keeps this id for web search, whether or not search is on.
  lifecycle {
    precondition {
      condition     = each.key != "web-search"
      error_message = "A tool server is named web-search, which web search uses. Rename it in config/tools.local.json."
    }
  }
}

# ---------------------------------------------------------------------------
# Web search (#241)
# ---------------------------------------------------------------------------

# Only the search itself. One AWS page also lists InvokeGateway for this role,
# which is what a caller of the Gateway needs; see docs/web-search-design.md.
resource "aws_iam_role_policy" "tools_gateway_web_search" {
  count = local.web_search_count

  name = "web-search"
  role = aws_iam_role.tools_gateway[0].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "bedrock-agentcore:InvokeWebSearch"
      Resource = local.web_search_tool_arn
    }]
  })
}

# The target's name is part of the tool's name: web-search___WebSearch.
resource "aws_bedrockagentcore_gateway_target" "web_search" {
  count = local.web_search_count

  gateway_identifier = aws_bedrockagentcore_gateway.tools[0].gateway_id
  name               = "web-search"

  target_configuration {
    mcp {
      connector {
        source {
          connector_id = "web-search"
          # Pinned, so that AWS changing its default changes nothing here.
          version = "1.3.1"
        }

        configuration {
          name = "WebSearch"
          # Blocked domains apply to every search and are hidden from the model.
          # AWS refuses an empty list, so there is none without domains.
          parameter_values = length(var.web_search_blocked_domains) == 0 ? jsonencode({}) : jsonencode({
            domainFilter = { exclude = sort(tolist(var.web_search_blocked_domains)) }
          })
        }
      }
    }
  }

  # The connector signs with the Gateway's own role.
  credential_provider_configuration {
    gateway_iam_role {}
  }

  depends_on = [aws_iam_role_policy.tools_gateway_web_search]

  lifecycle {
    precondition {
      condition     = contains(local.web_search_regions, var.aws_region)
      error_message = "AWS does not offer this Web Search connector in aws_region. Set web_search_enabled = false or use a supported Region."
    }
  }
}

# ---------------------------------------------------------------------------
# What the chat function needs (#150)
# ---------------------------------------------------------------------------

# Signs the half-finished reply that the browser holds while the user decides on
# a tool call. It is in the state, and in the function's settings. No secret
# service, so no charge. Replacing it only voids approvals still waiting.
resource "random_password" "tools_signing_key" {
  count = local.tools_count

  length  = 64
  special = false
}

locals {
  # Either switch: chat calls the Gateway for both.
  tools_chat_count = var.enable_cognito ? local.tools_count : 0

  # What a user may turn on (#242). Each switch brings only its own.
  web_search_chat_environment = {
    for name, value in {
      WEB_SEARCH_ENABLED       = "true"
      WEB_SEARCH_DAILY_LIMIT   = tostring(var.web_search_daily_limit_per_user)
      WEB_SEARCH_MONTHLY_LIMIT = tostring(var.web_search_monthly_limit)
      WEB_SEARCH_RESULTS       = tostring(var.web_search_results)
      # #245: the check of the sites in the results.
      WEB_SEARCH_DOMAIN_FILTER       = var.web_search_domain_filter
      WEB_SEARCH_MIN_DOMAIN_AGE_DAYS = tostring(var.web_search_min_domain_age_days)
      # #262: the list itself is a file in the chat function's zip (api.tf).
      WEB_SEARCH_BLOCKED_MESSAGE = var.web_search_blocked_message
    } : name => value if var.web_search_enabled
  }

  # Empty while both are off.
  tools_chat_environment = {
    for i in range(local.tools_chat_count) : "TOOLS_GATEWAY_URL" => aws_bedrockagentcore_gateway.tools[i].gateway_url
  }
  tools_chat_secret = {
    for i in range(local.tools_chat_count) : "TOOLS_SIGNING_KEY" => random_password.tools_signing_key[i].result
  }
}

resource "aws_iam_role_policy" "chat_tools" {
  count = local.tools_chat_count

  name = "call-tools"
  role = aws_iam_role.api_function["chat"].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      # IAM cannot allow one tool and not another: the function does that.
      Effect   = "Allow"
      Action   = "bedrock-agentcore:InvokeGateway"
      Resource = aws_bedrockagentcore_gateway.tools[0].gateway_arn
    }]
  })
}
