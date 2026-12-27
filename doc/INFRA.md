# Infrastructure — OneMillionBeers MVP

## Overview

Single EC2 instance running Docker Compose (backend + frontend + collector + gateway/nginx) with managed RDS PostgreSQL and S3 for photo storage. No ECS, no EKS, no ALB — Docker Compose on EC2 preserves the existing deploy pipeline with minimal change.

**AWS region:** `us-east-1`
**Terraform state:** Remote S3 + DynamoDB locking

---

## Architecture

### Network — Custom VPC

```
VPC: 10.0.0.0/16
  ├── Public subnet A   10.0.1.0/24  (us-east-1a)  — EC2, nginx
  ├── Private subnet A  10.0.2.0/24  (us-east-1a)  — RDS primary
  └── Private subnet B  10.0.3.0/24  (us-east-1b)  — RDS subnet group (AWS requires ≥2 AZs)

Internet Gateway → attached to VPC
Route table (public):  0.0.0.0/0 → IGW
Route table (private): local only (no NAT Gateway — saves ~$32/mo)
```

No NAT Gateway. EC2 is in the public subnet with its own internet route. RDS never needs outbound internet access.

### Compute — EC2 t3.small

| Property             | Value                                                        |
| -------------------- | ------------------------------------------------------------ |
| AMI                  | Ubuntu 22.04 LTS                                             |
| Instance type        | t3.small (2 vCPU, 2 GB RAM)                                  |
| Storage              | 30 GB gp3 root volume                                        |
| Elastic IP           | Attached (free while attached; stable DNS target)            |
| IAM Instance Profile | `omb-ec2-role` — grants S3 access without static credentials |
| IMDSv2               | Enforced (prevents SSRF-via-metadata attacks)                |

All four services (backend, frontend, collector, gateway/nginx) run here via Docker Compose. Let's Encrypt via Certbot sidecar — no ALB/ACM required.

### Database — RDS PostgreSQL 16

| Property           | Value                                         |
| ------------------ | --------------------------------------------- |
| Engine             | PostgreSQL 16                                 |
| Instance class     | db.t4g.micro (Graviton ARM, ~$12.42/mo)       |
| Deployment         | Single-AZ (us-east-1a)                        |
| Storage            | 20 GB gp2, autoscale up to 100 GB             |
| Public access      | No                                            |
| Encryption at rest | Enabled (default)                             |
| Automated backups  | 7-day retention (point-in-time recovery)      |
| SSL                | Required (`?sslmode=require` in DATABASE_URL) |

Access: security group allows port 5432 from EC2 security group only.

### Object Storage — S3

| Property     | Value                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------- |
| Bucket       | `onemillionbeers-photos-prod`                                                            |
| Public read  | Yes — bucket policy grants `s3:GetObject` to `*` (photos are served by URL)              |
| Write access | EC2 IAM instance profile only — no static credentials                                    |
| Versioning   | Disabled (photos are immutable)                                                          |
| CORS         | GET allowed from `https://onemillionbeers.co.za` and `https://www.onemillionbeers.co.za` |

### Photo CDN — CloudFront

`img.onemillionbeers.co.za` is a CloudFront distribution in front of the photos bucket (`infra/cdn.tf`).

| Property       | Value                                                                             |
| -------------- | --------------------------------------------------------------------------------- |
| Photos         | Edge copy kept 30 days, browser copy 1 day                                        |
| Group avatars  | Edge and browser copy kept 1 hour — the object is overwritten on every group sync |
| Revoked photos | Collector deletes the S3 object, then invalidates the path on the distribution    |
| Bucket access  | Still public — rows logged before the CDN hold direct S3 URLs                     |

The collector uses the CDN only when these SSM parameters exist; without them it behaves as before:

| Parameter                          | Effect                                         |
| ---------------------------------- | ---------------------------------------------- |
| `/omb/STORAGE_CDN_DISTRIBUTION_ID` | Photo deletes also invalidate the edge copy    |
| `/omb/STORAGE_CDN_URL`             | New photo and avatar URLs are built on the CDN |

Rollout order:

1. Apply the CDN resources only — an untargeted apply is not safe on this stack:

   ```bash
   terraform apply \
     -target=aws_cloudfront_distribution.photos \
     -target=aws_route53_record.cdn \
     -target=aws_iam_policy.s3_photos
   ```

2. Check that an existing photo loads from `https://img.onemillionbeers.co.za/photos/...`.
3. Create `/omb/STORAGE_CDN_DISTRIBUTION_ID` from the `cdn_distribution_id` output and deploy.
4. Create `/omb/STORAGE_CDN_URL` (`https://img.onemillionbeers.co.za`) and deploy. Revoke a test photo and confirm both the S3 and the CDN URL stop serving it.

To roll back, delete `/omb/STORAGE_CDN_URL` and deploy. Rows already written with CDN URLs keep working while the distribution exists.

### Security Groups

**sg-ec2-omb**

| Direction | Port | Source               | Reason                                  |
| --------- | ---- | -------------------- | --------------------------------------- |
| Inbound   | 80   | 0.0.0.0/0            | HTTP → HTTPS redirect                   |
| Inbound   | 443  | 0.0.0.0/0            | Public HTTPS                            |
| Inbound   | 22   | GitHub Actions CIDRs | Deploy pipeline SSH                     |
| Outbound  | all  | 0.0.0.0/0            | GHCR pulls, Let's Encrypt, S3, WhatsApp |

**Operator shell access: AWS SSM Session Manager**
No inbound port 22 for operators. SSM Session Manager provides shell access via AWS API (outbound HTTPS from EC2). Requires `AmazonSSMManagedInstanceCore` policy on EC2 role and AWS CLI + Session Manager plugin installed locally.

**sg-rds-omb**

| Direction | Port | Source     | Reason                  |
| --------- | ---- | ---------- | ----------------------- |
| Inbound   | 5432 | sg-ec2-omb | Backend connects to RDS |
| Outbound  | —    | —          | None                    |

### IAM

**Role: `omb-ec2-role`** (EC2 instance profile)

- `s3:PutObject` on `arn:aws:s3:::onemillionbeers-photos-prod/*`
- `s3:GetObject` on `arn:aws:s3:::onemillionbeers-photos-prod/*`
- `s3:ListBucket` on `arn:aws:s3:::onemillionbeers-photos-prod`
- `AmazonSSMManagedInstanceCore` managed policy (SSM Session Manager)

No IAM user for GitHub Actions — images go to GHCR (not ECR), EC2 access is via SSH key.

---

## Cost Estimate (Monthly)

| Resource             | Spec                         | Cost        |
| -------------------- | ---------------------------- | ----------- |
| EC2 t3.small         | On-demand, us-east-1         | ~$17.00     |
| EBS gp3 30 GB        | Root volume                  | ~$2.40      |
| Elastic IP           | Attached to running instance | $0.00       |
| RDS db.t4g.micro     | PostgreSQL 16, Single-AZ     | ~$12.42     |
| RDS EBS gp2 20 GB    | DB storage                   | ~$2.30      |
| S3 — photos bucket   | 10 GB photos                 | ~$0.23      |
| S3 — terraform state | KB of state files            | ~$0.00      |
| S3 requests          | 100K PUT + 1M GET            | ~$0.05      |
| DynamoDB — tf locks  | On-demand, near-zero usage   | ~$0.00      |
| Data transfer out    | ~5 GB/mo                     | ~$0.45      |
| Tailscale            | Personal plan (operator VPN) | $0.00       |
| **Total**            |                              | **~$35/mo** |

Free tier note: RDS db.t4g.micro and EC2 t3.micro are free-tier eligible for 12 months on new AWS accounts.

---

## Resilience & Failover

### What survives EC2 failure

- **RDS:** all application data safe; managed backups with 7-day point-in-time recovery
- **S3:** all photos safe; 11 nines durability

### Recovery procedure (target: <30 min)

1. Launch new EC2 from AMI snapshot (or fresh instance + user-data bootstrap)
2. Re-associate Elastic IP (DNS unchanged)
3. Restore `/opt/onemillionbeers/.env` from secure backup
4. `docker compose pull && docker compose up -d`
5. Health check passes → service restored

### AMI snapshots (recommended)

Schedule weekly AMI snapshots via AWS Backup (free tier covers 1 backup plan). Reduces recovery to: launch from AMI → re-associate EIP → done (~10 min).

### Container restart policy

All services in `docker-compose.yml` use `restart: unless-stopped`. Containers restart automatically after crash or EC2 reboot.

### SSL certificates

Certbot runs as a one-shot Docker container (not a long-running sidecar). Certs are stored in Docker volume `onemillionbeers_certbot-certs` and survive container restarts. A cron job on the EC2 triggers renewal twice a month — certbot only actually renews when fewer than 30 days remain, so running it twice a month gives a safe buffer within the 90-day Let's Encrypt validity window.

Re-issue required if Elastic IP changes (DNS must point to new IP first).

---

## GitHub Actions — Deploy Integration

### GitHub Secrets (set after `terraform apply`)

| Secret        | Value                                            |
| ------------- | ------------------------------------------------ |
| `EC2_HOST`    | Elastic IP address (from Terraform output)       |
| `EC2_USER`    | `ubuntu`                                         |
| `EC2_SSH_KEY` | Private key PEM (matching key pair in Terraform) |

### Deploy flow

```
Push to main
  → CI passes (test / lint / typecheck / build)
  → Deploy workflow:
      1. Build images tagged :GIT_SHA (first 8 chars)
      2. Push to GHCR (ghcr.io/<owner>/omb-{backend,frontend,collector,gateway}:<SHA>)
      3. SSH to EC2_HOST
      4. Write .env.sha (GIT_SHA + GITHUB_REPOSITORY)
      5. docker compose pull
      6. docker compose up -d
      7. Health check: curl https://onemillionbeers.co.za/api/health
```

### Files on EC2 at /opt/onemillionbeers/

```
/opt/onemillionbeers/
  docker-compose.yml   — copied during bootstrap
  .env                 — never committed; secrets; owned by root, chmod 600
  .env.sha             — injected by deploy pipeline (GIT_SHA)
```

### Production .env

```bash
DATABASE_URL=postgres://omb:PASSWORD@<RDS_ENDPOINT>:5432/omb?sslmode=require
STORAGE_ENDPOINT=https://s3.amazonaws.com
STORAGE_PUBLIC_URL=https://onemillionbeers-photos-prod.s3.amazonaws.com
STORAGE_BUCKET=onemillionbeers-photos-prod
STORAGE_KEY=        # empty — IAM instance profile provides credentials
STORAGE_SECRET=     # empty — IAM instance profile provides credentials
STORAGE_REGION=us-east-1
STORAGE_CDN_URL=              # optional — see Photo CDN
STORAGE_CDN_DISTRIBUTION_ID=  # optional — see Photo CDN
ORIGIN=https://onemillionbeers.co.za
BACKEND_INTERNAL_URL=http://backend:3000
INTERNAL_API_TOKEN=   # 32+ byte random shared secret for /v1/internal/*
IDENTITY_HASH_KEY=    # 32+ byte random key for hashed phone numbers and group ids; never change it
LOG_LEVEL=info
```

**`INTERNAL_API_TOKEN` must exist in SSM Parameter Store before the deploy that introduces it.** The deploy builds `.env` from `/omb/*`, and both the backend and the collector validate their environment with Zod at startup — a missing token means both containers exit immediately and crash-loop. Create it first:

```bash
aws ssm put-parameter --name /omb/INTERNAL_API_TOKEN --type SecureString \
  --value "$(openssl rand -hex 32)" --region us-east-1
```

Rotating `INTERNAL_API_TOKEN` means updating the parameter and redeploying; backend and collector come up together in the same `docker compose up -d`, so the mismatch window is only as long as the container restart.

**`IDENTITY_HASH_KEY` must also exist before the deploy that introduces it.** Without it the deploy stops at its first `docker compose` command and the running site is left alone.

```bash
aws ssm put-parameter --name /omb/IDENTITY_HASH_KEY --type SecureString \
  --value "$(openssl rand -hex 32)" --region us-east-1
```

Keep a copy in a password manager, apart from any database backup. Unlike the token it cannot be rotated: a different key disconnects every user and group from their history. The first start converts existing rows and erases stored phone numbers, so if you take a manual snapshot first, delete it once the deploy is confirmed. Other copies made earlier expire on their own: automated RDS backups after 7 days, CloudWatch logs after 14.

After that conversion, prefer fixing forward. An older backend does not recognise converted rows and creates duplicate users and groups; the next start of the current version merges them.

`STORAGE_KEY` and `STORAGE_SECRET` are intentionally empty in production. The collector's S3 client omits explicit credentials when these are empty, falling back to the AWS SDK credential chain (EC2 instance profile → IMDS).

---

## Terraform Structure

```
infra/
  providers.tf        — AWS provider, Terraform version constraints, remote state backend
  variables.tf        — aws_region, environment, db_password, ec2_public_key
  terraform.tfvars    — variable values (gitignored)
  vpc.tf              — VPC, subnets, IGW, route tables, associations
  security_groups.tf  — sg-ec2-omb, sg-rds-omb
  iam.tf              — EC2 instance profile, S3 + SSM policies
  ec2.tf              — EC2 instance, Elastic IP, key pair
  rds.tf              — DB subnet group, RDS instance
  s3.tf               — Photos bucket, bucket policy, CORS
  cdn.tf              — CloudFront distribution for photos, certificate, DNS
  outputs.tf          — ec2_public_ip, rds_endpoint, s3_bucket_name
```

**Remote state:**

- Bucket: `omb-terraform-state` (versioning enabled; must exist before `terraform init`)
- DynamoDB table: `omb-terraform-locks` (partition key: `LockID`, on-demand billing)
- Both in `us-east-1`

---

## Bootstrap Sequence (First-Time Setup)

**1. AWS prerequisites**

```bash
# Create IAM user terraform-admin with AdministratorAccess
# Configure ~/.aws/credentials
```

**2. Bootstrap Terraform remote state (one-time, manual)**

```bash
aws s3api create-bucket --bucket omb-terraform-state --region us-east-1
aws s3api put-bucket-versioning --bucket omb-terraform-state \
  --versioning-configuration Status=Enabled
aws s3api put-public-access-block --bucket omb-terraform-state \
  --public-access-block-configuration \
  "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true"

aws dynamodb create-table --table-name omb-terraform-locks \
  --attribute-definitions AttributeName=LockID,AttributeType=S \
  --key-schema AttributeName=LockID,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  --region us-east-1
```

**3. SSH key pair**

```bash
ssh-keygen -t ed25519 -f omb-deploy
# Add public key to terraform.tfvars as ec2_public_key
# Store private key as GitHub Secret EC2_SSH_KEY
```

**4. Terraform**

```bash
cd infra
terraform init
terraform plan   # verify ~15 resources
terraform apply
```

**5. DNS**
DNS records for `onemillionbeers.co.za` are managed by `infra/route53.tf` and applied automatically via `terraform apply`.

**6. EC2 bootstrap**

```bash
ssh -i omb-deploy ubuntu@<ELASTIC_IP>
# Install Docker + compose plugin
sudo apt-get update && sudo apt-get install -y docker.io docker-compose-plugin
sudo usermod -aG docker ubuntu

# Create app directory
sudo mkdir -p /opt/onemillionbeers
sudo chown ubuntu:ubuntu /opt/onemillionbeers

# Copy docker-compose.yml from repo
# Create .env with production values (see above)
chmod 600 /opt/onemillionbeers/.env
```

**7. First deploy**

```bash
cd /opt/onemillionbeers
docker compose pull
docker compose up -d
```

**8. SSL**

```bash
docker compose run --rm certbot certonly --webroot \
  --webroot-path=/var/www/certbot \
  -d onemillionbeers.co.za \
  -d www.onemillionbeers.co.za
```

**9. SSL auto-renewal cron job**

Set up a cron job that renews the cert twice a month and reloads nginx if renewed:

```bash
(crontab -l 2>/dev/null; echo "0 3 1,15 * * cd /opt/onemillionbeers && docker compose run --rm certbot renew --cert-name onemillionbeers.co.za && docker exec onemillionbeers-nginx-1 nginx -s reload") | crontab -
```

Verify it was added:

```bash
crontab -l
```

**11. GitHub Secrets**
Set `EC2_HOST` (Elastic IP), `EC2_USER` (`ubuntu`), `EC2_SSH_KEY` (private key PEM).

**12. Verify**

```bash
curl https://onemillionbeers.co.za/api/health
# → {"status":"ok"}
```

**13. First automated deploy**
Push a commit to main → GitHub Actions completes end-to-end.

---

## Database Access (Operator)

RDS is in a private subnet with no public endpoint. Access is via an SSH tunnel through the EC2 instance, using SSM Session Manager as the SSH transport — no port 22 exposed, no static IP required.

### Prerequisites

- AWS CLI configured with credentials that have SSM access
- [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) installed
- SSH keypair at `~/.ssh/omb` (private) — one-time setup below

### One-time setup

**1. Generate an SSH keypair locally:**

```bash
ssh-keygen -t ed25519 -f ~/.ssh/omb -C "omb-db-access"
```

**2. Install the public key on EC2 via SSM Run Command:**

```bash
aws ssm send-command \
  --instance-ids "$(aws ec2 describe-instances \
    --filters "Name=tag:Name,Values=omb-app" "Name=instance-state-name,Values=running" \
    --query "Reservations[0].Instances[0].InstanceId" --output text)" \
  --document-name "AWS-RunShellScript" \
  --parameters "commands=[\"mkdir -p /home/ubuntu/.ssh && chmod 700 /home/ubuntu/.ssh && echo '$(cat ~/.ssh/omb.pub)' >> /home/ubuntu/.ssh/authorized_keys && chmod 600 /home/ubuntu/.ssh/authorized_keys\"]"
```

**3. Add to `~/.ssh/config`:**

```
Host omb-ec2
  HostName i-01f6dd64f9a0d4f29
  User ubuntu
  IdentityFile ~/.ssh/omb
  ProxyCommand aws ssm start-session --target %h --document-name AWS-StartSSHSession --parameters 'portNumber=%p'
```

Test it: `ssh omb-ec2` — you should land on the EC2 shell.

### Reconnecting (every session)

**1. Open the SSM port-forward tunnel in a terminal and keep it open:**

```bash
aws ssm start-session --target i-01f6dd64f9a0d4f29 \
  --document-name AWS-StartPortForwardingSession \
  --parameters '{"portNumber":["22"],"localPortNumber":["2222"]}'
```

**2. Connect DBeaver** using the saved connection profile (see below). The tunnel must be running before clicking Connect.

**3. When done**, close DBeaver and `Ctrl+C` the terminal to tear down the tunnel.

### DBeaver connection profile

| Tab  | Field          | Value                                                   |
| ---- | -------------- | ------------------------------------------------------- |
| Main | Host           | `omb-postgres.c1iu6gyko09u.us-east-1.rds.amazonaws.com` |
| Main | Port           | `5432`                                                  |
| Main | Database       | `omb`                                                   |
| Main | Username       | `omb`                                                   |
| Main | Password       | from `/omb/DATABASE_URL` in SSM Parameter Store         |
| SSH  | Host/IP        | `localhost`                                             |
| SSH  | Port           | `2222`                                                  |
| SSH  | Username       | `ubuntu`                                                |
| SSH  | Auth method    | Public Key                                              |
| SSH  | Private key    | `/home/gerni/.ssh/omb`                                  |
| SSH  | Implementation | SSHJ                                                    |

**To retrieve the password:**

```bash
aws ssm get-parameter --name "/omb/DATABASE_URL" --with-decryption --query "Parameter.Value" --output text
# Format: postgres://omb:<password>@<endpoint>:5432/omb?sslmode=require
```

### How it works

```
DBeaver → localhost:2222
              ↓ SSM port-forward tunnel
          EC2 sshd (port 22) → RDS :5432
```

SSM authenticates via AWS credentials. SSH authenticates via the `~/.ssh/omb` keypair. No inbound ports are opened in the security group.

---

## WAHA Dashboard (Operator)

WAHA's built-in dashboard manages the WhatsApp numbers: status of each session,
start / stop / restart / log out, and re-linking by QR or pairing code. It is
reachable only over a private Tailscale network (a tailnet), from a phone or a
PC, at:

```
https://omb-prod.<tailnet>.ts.net/dashboard
```

Nothing about it is exposed to the internet: no port is published, no nginx
route exists, and the security group is unchanged.

### How it works

```
phone / PC (Tailscale app)
        ↓ WireGuard, end-to-end encrypted; direct, or via a Tailscale relay
tailscale container (Docker network, outbound connections only)
        ↓ HTTP, inside Docker
waha:3000  (/dashboard and /api)
```

- The `tailscale` container dials **out** to Tailscale's coordination server and
  to its peers, over the same egress path as every other container. Replies are
  let back in by the stateful security group, so no inbound rule is needed.
- It runs in **userspace mode** and proxies only what its serve config lists
  (`configs: tailscale-serve` in `docker-compose.yml`): HTTPS on 443 to
  `http://waha:3000`. Postgres, the backend and the collector are not reachable
  through it.
- Tailscale issues the `ts.net` certificate from Let's Encrypt, so the hostname
  appears in public certificate-transparency logs. It does not resolve outside
  the tailnet.
- Devices use a split tunnel: only traffic to the tailnet goes through it.

Three independent checks guard WAHA: the tailnet access policy (who can reach
`tag:omb-server`, and on which port), WAHA's dashboard login, and the
`X-Api-Key` header on every API call.

### One-time setup

**1. Tailnet.** Sign in at [login.tailscale.com](https://login.tailscale.com).
The free Personal plan covers this (non-commercial use only).

**2. DNS.** Under **DNS**, keep MagicDNS on and enable **HTTPS Certificates**.

**3. Access policy.** Under **Access controls**, create the tag `omb-server`
(owner `autogroup:admin`), then one rule. The equivalent policy JSON:

```json
{
  "tagOwners": { "tag:omb-server": ["autogroup:admin"] },
  "grants": [{ "src": ["autogroup:member"], "dst": ["tag:omb-server"], "ip": ["tcp:443"] }],
  "tests": [
    {
      "src": "<you>@github",
      "accept": ["tag:omb-server:443"],
      "deny": ["tag:omb-server:22", "tag:omb-server:3000"]
    }
  ]
}
```

With no other grants, the server cannot reach your devices and devices cannot
reach each other.

**4. Auth key.** Under **Settings → Keys**, generate an auth key: reusable
**off**, expiry **1 day**, pre-approved **on**, tags **`tag:omb-server`**. Store
it from your own terminal before the deploy that starts the container:

```bash
aws ssm put-parameter --name /omb/TS_AUTHKEY --type SecureString --region us-east-1 \
  --value 'tskey-auth-…'
```

The container logs in with it once and keeps its identity in the
`tailscale-state` volume (`TS_AUTH_ONCE`). After the first successful deploy,
delete the parameter:

```bash
aws ssm delete-parameter --name /omb/TS_AUTHKEY --region us-east-1
```

A new key is only needed if that volume is lost.

**5. Devices.** Install Tailscale on the phone and the PC and sign in with the
same account. Check from the PC:

```bash
tailscale ping omb-prod   # "via DERP" = relayed, an IP:port = direct; both work
```

### Logging in to the dashboard

**Dashboard login.** `/omb/WAHA_DASHBOARD_USERNAME` and
`/omb/WAHA_DASHBOARD_PASSWORD` (SecureString). Keep them in a password manager
too. The deploy single-quotes every value in `.env`, so anything but a single
quote is safe. Without them WAHA generates a new login on every start and prints
it to its logs.

The deploy's `up` includes WAHA, so a change to either parameter (or to
`WAHA_API_KEY`) recreates it on the next deploy. The pairing survives in
`waha-sessions`; ingestion pauses for about a minute.

**API key.** The dashboard is a browser app that calls WAHA's API directly and
can manage several WAHA servers, so the dashboard login does not give it the
API key. Once per browser: open **Workers**, edit the **WAHA** entry, leave the
URL as is, and paste `WAHA_API_KEY`:

```bash
aws ssm get-parameter --name /omb/WAHA_API_KEY --region us-east-1 --query Parameter.Value --output text
```

The key is stored in that browser's `localStorage`, and the dashboard puts it in
media links (`?x-api-key=`), so it can end up in browser history.

### Adding a WhatsApp number

Pair it in the dashboard (**Sessions → Start New**, then QR or pairing code). That
is all: WAHA's global webhook (`WHATSAPP_HOOK_*` in `docker-compose.yml`) sends
every session's messages to the collector, and the collector finds the session by
asking WAHA. So every number linked in this WAHA is a beer source; only bot numbers
belong here. A number left half-paired keeps the session alarm firing, so stop or
delete it.

A session's own webhooks are delivered on top of the global one. Leave them empty,
or every event reaches the collector twice. Ingestion counts the second copy as a
duplicate, so nothing breaks, but the work doubles.

**Once, after the release that introduced the global webhook:** the `default`
session still has the webhook the old collector set on it. In the dashboard open
**Sessions → default → Configuration**, delete its webhook and save. WAHA restarts
the session in a couple of seconds and keeps the pairing.

### Lost or replaced device

1. Remove the device under **Machines** in the Tailscale admin console. It loses
   access immediately.
2. Rotate `WAHA_API_KEY`: the dashboard stored it on that device. This changes
   the collector and WAHA together on the next deploy.

### Troubleshooting

- **Certificate error on first visit.** The first Let's Encrypt order can fail
  as `invalid` while the DNS challenge propagates. Retry from the instance:
  `docker exec onemillionbeers-tailscale-1 tailscale cert --cert-file=/tmp/c.crt --key-file=/tmp/c.key omb-prod.<tailnet>.ts.net && docker exec onemillionbeers-tailscale-1 rm /tmp/c.crt /tmp/c.key`
- **The node is `omb-prod-1`, not `omb-prod`.** Another device already holds the
  name. Remove the stale one under **Machines**, then rename this one.
- **Container stuck asking to log in.** `/omb/TS_AUTHKEY` was missing, spent or
  expired on a fresh `tailscale-state` volume. Create a new key (step 4) and
  redeploy.
- **Tailscale itself is down.** Existing connections usually keep working. The
  fallback is an SSM shell on the instance and WAHA's API from inside its
  container, e.g.
  `sudo docker exec onemillionbeers-waha-1 sh -c 'curl -s -H "X-Api-Key: $WAHA_API_KEY" localhost:3000/api/sessions'`.
  WAHA's port is not published on the host, so an SSM port-forward does not
  reach it.

---

## Verification Checklist

- [ ] `terraform plan` shows ~15 resources, no errors
- [ ] `terraform apply` completes; outputs show EC2 IP, RDS endpoint, S3 bucket name
- [ ] SSH to EC2 Elastic IP works with deploy key
- [ ] `docker compose up -d` brings all 4 containers healthy
- [ ] `curl https://onemillionbeers.co.za/api/health` → `{"status":"ok"}`
- [ ] `curl https://onemillionbeers.co.za/health` → 200
- [ ] `curl -I https://www.onemillionbeers.co.za` → 301 redirect to apex
- [ ] GitHub Actions deploy completes end-to-end on test push to main
- [ ] Beer photo upload → S3 URL publicly accessible in browser
- [ ] `docker exec backend psql $DATABASE_URL -c "SELECT 1"` succeeds with SSL
