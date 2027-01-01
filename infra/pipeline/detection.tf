# An email each time either role is assumed, or an attempt is refused, through
# the app's alarms topic (infra/dev, which must be applied first). EventBridge
# sees these calls only while a CloudTrail trail is logging.

data "aws_sns_topic" "alarms" {
  name = "${local.name}-alarms"
}

resource "aws_cloudwatch_event_rule" "role_assumed" {
  name        = "${local.pipeline}-role-assumed"
  description = "A deploy pipeline role was assumed or refused"

  # STS calls are read-only events, which ENABLED alone does not pass on.
  state = "ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS"

  event_pattern = jsonencode({
    source      = ["aws.sts"]
    detail-type = ["AWS API Call via CloudTrail"]
    detail = {
      eventName         = ["AssumeRoleWithWebIdentity"]
      requestParameters = { roleArn = [for role in aws_iam_role.pipeline : role.arn] }
    }
  })
}

resource "aws_cloudwatch_event_target" "role_assumed" {
  rule = aws_cloudwatch_event_rule.role_assumed.name
  arn  = data.aws_sns_topic.alarms.arn

  input_transformer {
    input_paths = {
      time  = "$.time"
      role  = "$.detail.requestParameters.roleArn"
      error = "$.detail.errorCode"
    }
    input_template = "\"Deploy role <role> used at <time>. Error, if refused: <error>. If you did not expect this, see infra/pipeline/README.md.\""
  }
}

# A topic policy replaces the default one, so the first statement is the default,
# which the alarms rely on.
resource "aws_sns_topic_policy" "alarms" {
  arn = data.aws_sns_topic.alarms.arn

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "Account"
        Effect    = "Allow"
        Principal = { AWS = "*" }
        Action = [
          "sns:AddPermission",
          "sns:DeleteTopic",
          "sns:GetTopicAttributes",
          "sns:ListSubscriptionsByTopic",
          "sns:Publish",
          "sns:RemovePermission",
          "sns:SetTopicAttributes",
          "sns:Subscribe",
        ]
        Resource  = data.aws_sns_topic.alarms.arn
        Condition = { StringEquals = { "AWS:SourceOwner" = local.account } }
      },
      {
        Sid       = "RoleUseRule"
        Effect    = "Allow"
        Principal = { Service = "events.amazonaws.com" }
        Action    = "sns:Publish"
        Resource  = data.aws_sns_topic.alarms.arn
      },
    ]
  })
}

# The first copy of management events is free; the bucket storage is billed by
# use, with no fixed charge.
resource "aws_s3_bucket" "trail" {
  count = var.create_trail ? 1 : 0

  bucket_prefix = "${local.pipeline}-trail-"
}

resource "aws_s3_bucket_public_access_block" "trail" {
  count = var.create_trail ? 1 : 0

  bucket                  = aws_s3_bucket.trail[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_lifecycle_configuration" "trail" {
  count = var.create_trail ? 1 : 0

  bucket = aws_s3_bucket.trail[0].id

  rule {
    id     = "expire"
    status = "Enabled"

    filter {}

    expiration {
      days = 90
    }
  }
}

resource "aws_s3_bucket_policy" "trail" {
  count = var.create_trail ? 1 : 0

  bucket = aws_s3_bucket.trail[0].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "TrailChecksAcl"
        Effect    = "Allow"
        Principal = { Service = "cloudtrail.amazonaws.com" }
        Action    = "s3:GetBucketAcl"
        Resource  = aws_s3_bucket.trail[0].arn
        Condition = { StringEquals = { "aws:SourceArn" = local.trail_arn } }
      },
      {
        Sid       = "TrailWrites"
        Effect    = "Allow"
        Principal = { Service = "cloudtrail.amazonaws.com" }
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.trail[0].arn}/AWSLogs/${local.account}/*"
        Condition = {
          StringEquals = {
            "s3:x-amz-acl"  = "bucket-owner-full-control"
            "aws:SourceArn" = local.trail_arn
          }
        }
      },
    ]
  })
}

locals {
  trail_arn = "arn:${local.partition}:cloudtrail:${var.aws_region}:${local.account}:trail/${local.pipeline}"
}

resource "aws_cloudtrail" "account" {
  count = var.create_trail ? 1 : 0

  name                       = local.pipeline
  s3_bucket_name             = aws_s3_bucket.trail[0].id
  is_multi_region_trail      = true
  enable_log_file_validation = true

  depends_on = [aws_s3_bucket_policy.trail]
}
