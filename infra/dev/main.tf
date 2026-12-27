# The single development root configuration. F-12 adds the static frontend in
# frontend.tf; later issues add their resources here.

locals {
  # The address the browser uses. Without a custom domain it is known only
  # after the distribution exists, so nothing the distribution depends on may
  # use it: that would be a cycle.
  site_url = var.use_custom_domain ? "https://${var.site_domain_name}" : "https://${aws_cloudfront_distribution.site.domain_name}"

  # The Vite dev and preview servers.
  local_dev_url = "http://localhost:5173"

  default_tags = {
    Project     = "openchat"
    Environment = "dev"
    Owner       = var.owner_tag
    CostCenter  = "openchat"
    ManagedBy   = "opentofu"
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = local.default_tags
  }
}

# CloudFront only accepts ACM certificates from us-east-1.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = local.default_tags
  }
}
