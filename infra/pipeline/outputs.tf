# These name the account: treat them as settings to paste, not to publish.

output "plan_role_arn" {
  description = "AWS_ROLE_ARN secret of the deploy-plan environment."
  value       = aws_iam_role.pipeline["plan"].arn
}

output "deploy_role_arn" {
  description = "AWS_ROLE_ARN secret of the deploy environment."
  value       = aws_iam_role.pipeline["deploy"].arn
}

output "boundary_name" {
  description = "Put this in infra/dev/terraform.tfvars as role_boundary_name."
  value       = aws_iam_policy.boundary.name
}
