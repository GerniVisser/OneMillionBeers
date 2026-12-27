# Ubuntu 22.04 LTS — latest AMI in us-east-1. Only used when the instance is first
# created; see the lifecycle block on aws_instance.app.
data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"] # Canonical

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd/ubuntu-jammy-22.04-amd64-server-*"]
  }

  filter {
    name   = "virtualization-type"
    values = ["hvm"]
  }
}

resource "aws_instance" "app" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = "t3.small"
  subnet_id              = aws_subnet.public_a.id
  vpc_security_group_ids = [aws_security_group.ec2.id]
  iam_instance_profile   = aws_iam_instance_profile.ec2.name

  root_block_device {
    volume_type           = "gp3"
    volume_size           = 30
    delete_on_termination = true
    encrypted             = true
  }

  # Enforce IMDSv2 — prevents SSRF-via-metadata attacks
  # Hop limit 2: host (1) + Docker container (2). Limit of 1 blocks containers
  # from reaching IMDS, preventing the AWS SDK from loading IAM credentials.
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 2
  }

  # Changing the AMI replaces the instance, and its root disk holds the WhatsApp
  # pairing and the TLS certificates. Without this, any apply after Canonical
  # publishes a new image would do that. Upgrade the OS deliberately instead.
  lifecycle {
    ignore_changes = [ami]
  }

  tags = { Name = "omb-app" }
}

resource "aws_eip" "app" {
  instance = aws_instance.app.id
  domain   = "vpc"

  tags = { Name = "omb-eip" }
}
