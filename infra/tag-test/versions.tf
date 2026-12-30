terraform {
  required_version = ">= 1.10.0, < 2.0.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
  }

  # Its own local state, never the real one. The path is given at init, outside
  # the checkout, so that removing a worktree cannot lose it (see README.md).
  backend "local" {}
}
