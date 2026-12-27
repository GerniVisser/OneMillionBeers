# Infrastructure — OneMillionBeers

## Overview

One EC2 instance runs every container with Docker Compose. PostgreSQL is managed by RDS, photos live in S3 behind CloudFront, and everything is defined in Terraform (`infra/`). No ECS, no EKS, no load balancer: the scale does not call for them.

**AWS region:** `us-east-1`
**Terraform state:** S3 with DynamoDB locking

---

## Architecture

### Network

```
VPC: 10.0.0.0/16
  ├── Public subnet A   10.0.1.0/24  (us-east-1a)  — EC2
  ├── Private subnet A  10.0.2.0/24  (us-east-1a)  — RDS
  └── Private subnet B  10.0.3.0/24  (us-east-1b)  — RDS subnet group (AWS requires ≥2 AZs)

Route table (public):  0.0.0.0/0 → Internet Gateway
Route table (private): local only (no NAT Gateway — saves ~$32/mo)
```

RDS never needs outbound internet access.

### Compute — EC2

| Property             | Value                                                                 |
| -------------------- | --------------------------------------------------------------------- |
| AMI                  | Ubuntu 22.04 LTS                                                      |
| Instance type        | t3.small (2 vCPU, 2 GB RAM)                                           |
| Storage              | 30 GB gp3 root volume, encrypted                                      |
| Elastic IP           | Stable DNS target                                                     |
| IAM instance profile | `omb-ec2-profile` — AWS access without static credentials             |
| IMDSv2               | Enforced, with hop limit 2 so that containers can use the IAM profile |
| SSH key pair         | None. Shell access is through SSM                                     |

### Containers

Defined in `docker-compose.yml`. All but certbot restart automatically.

| Service              | Role                                               | Memory limit |
| -------------------- | -------------------------------------------------- | ------------ |
| `nginx`              | TLS and routing. The only one with published ports | 128 MB       |
| `backend`            | API                                                | 256 MB       |
| `frontend`           | Website                                            | 256 MB       |
| `collector-whatsapp` | WhatsApp events to beers                           | 256 MB       |
| `waha`               | WhatsApp connection                                | 640 MB       |
| `tailscale`          | Private operator access to the WAHA dashboard      | 96 MB        |
| `certbot`            | Certificate issue and renewal, run on demand       | —            |

The limits exist because an unbounded WAHA once took the whole host down. They add up to about 1.6 GB of the host's 2 GB, so there is little room to raise one.

State that exists only on this host, in Docker volumes: `waha-sessions` (WhatsApp pairings), `tailscale-state` (its network identity) and `certbot-certs`. Nothing backs these up; all can be recreated by hand.

### Database — RDS PostgreSQL 16

| Property            | Value                                           |
| ------------------- | ----------------------------------------------- |
| Instance class      | db.t4g.micro (1 GB RAM)                         |
| Deployment          | Single-AZ (us-east-1a)                          |
| Storage             | 20 GB gp2, autoscale up to 100 GB, encrypted    |
| Public access       | No. Port 5432 is open to the EC2 security group |
| Automated backups   | 7-day retention (point-in-time recovery)        |
| Deletion protection | On                                              |
| SSL                 | Used by the backend, verified against AWS's CA  |

### Object storage — S3

| Bucket                        | Holds                                         | Access                                                   |
| ----------------------------- | --------------------------------------------- | -------------------------------------------------------- |
| `onemillionbeers-photos-prod` | `photos/` and `group-avatars/`                | Public read. Written and deleted by the instance profile |
| `onemillionbeers-deploy-prod` | `docker-compose.yml` and the migration script | Private. Written by the deploy, read by the instance     |

Neither is versioned, so a deleted photo cannot be recovered.

### Photo CDN — CloudFront

`img.onemillionbeers.co.za` is a CloudFront distribution in front of the photos bucket (`infra/cdn.tf`). New photo URLs point at it.

| Property       | Value                                                                          |
| -------------- | ------------------------------------------------------------------------------ |
| Photos         | Edge copy kept 30 days, browser copy 1 day                                     |
| Group avatars  | Edge and browser copy kept 1 hour. A changed avatar gets a new URL             |
| Revoked photos | Collector deletes the S3 object, then invalidates the path on the distribution |
| Bucket access  | Still public — rows logged before the CDN hold direct S3 URLs                  |

The collector uses the CDN only when these SSM parameters exist:

| Parameter                          | Value                               | Effect                                         |
| ---------------------------------- | ----------------------------------- | ---------------------------------------------- |
| `/omb/STORAGE_CDN_DISTRIBUTION_ID` | `cdn_distribution_id` output        | Photo deletes also invalidate the edge copy    |
| `/omb/STORAGE_CDN_URL`             | `https://img.onemillionbeers.co.za` | New photo and avatar URLs are built on the CDN |

When setting it up again, create the distribution ID first and the URL second, each followed by a deploy, so that no photo is served from the CDN before deletes can purge it.

To stop using the CDN, delete `/omb/STORAGE_CDN_URL` and deploy. Rows already written with CDN URLs keep working only while the distribution exists.

### DNS and email

Route 53 holds the zone, which was created outside Terraform; its records are in `route53.tf`. `www` redirects to the apex.

`ses.tf` sets up an SES sending identity for the domain, but nothing sends email through it today. Alarm emails go through SNS.

### Security groups

| Group     | Inbound                  | Outbound                                                       |
| --------- | ------------------------ | -------------------------------------------------------------- |
| `ec2-omb` | 80 and 443 from anywhere | All: image pulls, AWS APIs, WhatsApp, Tailscale, Let's Encrypt |
| `rds-omb` | 5432 from `ec2-omb`      | None                                                           |

There is no inbound SSH. Operators and deploys use SSM, which works over the instance's own outbound connection.

### IAM

**`omb-ec2-role`** (the instance, and through it every container):

- Photos bucket: read, write, delete, list
- CloudFront: create invalidations on the photo distribution
- Deploy bucket: read, list
- SSM Parameter Store: read `/omb/*`
- CloudWatch Logs: write `/omb/*`
- `AmazonSSMManagedInstanceCore`, for Session Manager and Run Command

**`omb-github-actions-deploy`** (GitHub Actions, through OIDC, from `main` only): run shell commands on the instance through SSM, and upload to the deploy bucket. Those commands run as root, so whoever can push to `main` controls the server.

---

## Secrets and configuration

SSM Parameter Store, under `/omb/`, is the source of truth. **Each deploy rewrites `/opt/onemillionbeers/.env` from it**, so an edit made on the server is lost. To change a value, update the parameter and redeploy.

| Parameter                     | Needed   | Notes                                                                                            |
| ----------------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                | Yes      | `postgres://omb:<password>@<rds endpoint>:5432/omb?sslmode=require`                              |
| `INTERNAL_API_TOKEN`          | Yes      | Shared by backend and collector, at least 32 characters                                          |
| `IDENTITY_HASH_KEY`           | Yes      | Keys the hashed phone numbers and group ids, at least 32 characters. **Never change or lose it** |
| `STORAGE_ENDPOINT`            | Yes      | `https://s3.amazonaws.com`                                                                       |
| `STORAGE_PUBLIC_URL`          | Yes      | `https://s3.amazonaws.com`, **without** the bucket: the collector adds it                        |
| `STORAGE_BUCKET`              | Yes      | `onemillionbeers-photos-prod`                                                                    |
| `STORAGE_REGION`              | Yes      | `us-east-1`                                                                                      |
| `WAHA_API_KEY`                | Yes      | Shared by WAHA and the collector                                                                 |
| `WAHA_DASHBOARD_USERNAME`     | Yes      | See [Logging in to the dashboard](#logging-in-to-the-dashboard)                                  |
| `WAHA_DASHBOARD_PASSWORD`     | Yes      | As above                                                                                         |
| `ALERT_EMAIL`                 | Yes      | Read by Terraform, not by a service. Must exist before `terraform apply`                         |
| `STORAGE_CDN_URL`             | Optional | See [Photo CDN](#photo-cdn--cloudfront)                                                          |
| `STORAGE_CDN_DISTRIBUTION_ID` | Optional | As above                                                                                         |
| `TS_AUTHKEY`                  | Once     | Only while Tailscale has no saved identity                                                       |
| `ORIGIN`, `LOG_LEVEL`         | Optional | Default to the production URL and `info`                                                         |

- **No value may contain a single quote.** The deploy refuses to write it and stops.
- **Create a parameter before deploying code that requires it.** The backend and collector exit at startup when a required value is missing.
- **There are no storage keys.** The collector gets its AWS access from the instance profile.

For example:

```bash
aws ssm put-parameter --name /omb/INTERNAL_API_TOKEN --type SecureString \
  --value "$(openssl rand -hex 32)" --region us-east-1
```

Add `--overwrite` to rotate it, then redeploy. The backend and collector restart together, and WAHA redelivers what fails in between.

### `IDENTITY_HASH_KEY`

Unlike the token, this key cannot be rotated: a different one disconnects every user and group from their history. Keep a copy in a password manager, apart from any database backup.

Without it a deploy stops at its first `docker compose` command and leaves the running site alone.

The first start of v0.7.29 converts existing rows and erases stored phone numbers. Copies made earlier expire on their own: automated RDS backups after 7 days, CloudWatch logs after 14. A manual snapshot does not, so delete any taken before the conversion once the deploy is confirmed.

After that conversion, prefer fixing forward to rolling back. An older backend does not recognise converted rows and creates duplicate users and groups; the next start of the current version merges them.

**GitHub repository secrets:**

| Secret                | Value                                                               |
| --------------------- | ------------------------------------------------------------------- |
| `AWS_DEPLOY_ROLE_ARN` | `github_actions_role_arn` Terraform output                          |
| `EC2_INSTANCE_ID`     | `ec2_instance_id` Terraform output. Changes if the host is replaced |

---

## Deploys

Every push to `main` that passes CI deploys (`.github/workflows/deploy.yml`):

1. Build the `backend`, `collector-whatsapp`, `frontend`, `gateway` and `flyway` images, tagged with the first 8 characters of the commit, and push them to GHCR
2. Assume the deploy role through OIDC, and upload `docker-compose.yml` and the migration script to the deploy bucket
3. On the instance, through SSM Run Command: fetch those files, write `.env` from Parameter Store and `.env.sha` with the image tag, pull images, run migrations, then `docker compose up`
4. Wait 15 seconds and check `/api/health` and `/health`

WAHA and Tailscale are recreated only when their configuration changes. Changing WAHA's image tag in `docker-compose.yml` therefore upgrades it on the next deploy; the pairings survive. Never rename the `waha` service: read the comment on it first.

**Rolling back.** Nothing rolls back by itself. Revert the commit on `main` and let it deploy, but do not go back past v0.7.29 (see [`IDENTITY_HASH_KEY`](#identity_hash_key)). Migrations are not undone, so a migration needs its own forward fix.

**Running Compose on the server.** Pass both env files, or the image names come out empty:

```bash
cd /opt/onemillionbeers
sudo docker compose --env-file .env --env-file .env.sha ps
```

---

## Monitoring

### Logs

Containers log to CloudWatch, one group each, kept 14 days: `/omb/nginx`, `/omb/backend`, `/omb/frontend`, `/omb/collector-whatsapp`, `/omb/waha`. Tailscale logs only on the host (`docker logs`). Our own services [keep phone numbers out](ARCHITECTURE.md#identity-and-privacy); WAHA's logs may contain them.

```bash
aws logs tail /omb/collector-whatsapp --since 1h --follow --region us-east-1
```

### Alarms

Alarms (`infra/alerts.tf`) email `ALERT_EMAIL` when they fire and again when they recover. AWS sends that address a confirmation link when it is first set up, and **nothing is delivered until it is clicked**.

| Alarm (`omb-…`)              | Fires when                                      | Look at first                                                           |
| ---------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------- |
| `api-down`                   | `/api/health` fails from outside                | Backend and nginx logs                                                  |
| `frontend-down`              | `/health` fails from outside                    | Frontend and nginx logs                                                 |
| `nginx-5xx`                  | 20+ server errors per 5 minutes, twice in a row | nginx logs                                                              |
| `no-beers-logged`            | No beer for 4 hours                             | WAHA dashboard, then collector logs                                     |
| `beers-lost`                 | 3+ failed photo attempts in 15 minutes          | Collector logs: storage, backend or WAHA failing                        |
| `whatsapp-session-unhealthy` | A number is down or unpaired for 15 minutes     | [WAHA dashboard](#waha-dashboard-operator); the log names the session   |
| `waha-connection-failure`    | WAHA fails to connect 3+ times in 15 minutes    | WAHA logs, before restarting it: often an outdated WhatsApp Web version |
| `backend-restart-loop`       | 3+ backend starts in an hour                    | Backend logs; probably out of memory                                    |
| `collector-restart-loop`     | 3+ collector starts in an hour                  | Collector logs                                                          |
| `ec2-status-check-failed`    | The host is unreachable                         | EC2 console; reboot                                                     |
| `rds-low-storage`            | Under 2 GB free                                 | Storage autoscaling                                                     |
| `rds-high-cpu`               | Over 80% for 15 minutes                         | Slow or analytical queries                                              |
| `rds-low-memory`             | Under 50 MB free for 15 minutes                 | As above                                                                |

`beers-lost` counts failed attempts, not lost beers: WAHA retries most of them, and one failure can log two matching lines. Three or more deploys in an hour also set off the restart alarms.

**Not covered:** host memory and disk, and certificate expiry. A failed certificate renewal raises no alarm until the site breaks.

---

## Terraform

```
infra/
  providers.tf         — AWS provider, version constraints, remote state backend
  variables.tf         — aws_region, environment, db_password
  terraform.tfvars     — variable values (gitignored; see terraform.tfvars.example)
  vpc.tf               — VPC, subnets, gateway, route tables
  security_groups.tf   — ec2-omb, rds-omb
  iam.tf               — instance role and its policies
  github-oidc.tf       — deploy role for GitHub Actions
  ec2.tf               — instance, Elastic IP
  rds.tf               — subnet group, database
  s3.tf                — photos and deploy buckets
  cdn.tf               — CloudFront distribution, certificate, DNS
  route53.tf           — DNS records
  ses.tf               — SES domain identity (unused)
  cloudwatch.tf        — log groups
  alerts.tf            — SNS topic, health checks, log metrics, alarms
  outputs.tf           — values needed for secrets and parameters
```

State is in the bucket `omb-terraform-state`, locked by the DynamoDB table `omb-terraform-locks`.

**Before applying,** read the plan. The instance's root disk holds the WhatsApp pairings and the certificates, so stop if the plan would replace `aws_instance.app`. New Ubuntu images no longer cause that (`ignore_changes` in `ec2.tf`), but changing its subnet, for example, still does. For the same reason, upgrade the operating system deliberately. `-target` limits an apply to what you are changing:

```bash
terraform apply -target=aws_cloudwatch_metric_alarm.rds_cpu
```

---

## Cost estimate (monthly)

An estimate at list prices, not taken from a bill.

| Resource            | Spec                            | Cost        |
| ------------------- | ------------------------------- | ----------- |
| EC2 t3.small        | On-demand, us-east-1            | ~$17.00     |
| EBS gp3 30 GB       | Root volume                     | ~$2.40      |
| Public IPv4 address | $0.005/hour, even when attached | ~$3.65      |
| RDS db.t4g.micro    | PostgreSQL 16, Single-AZ        | ~$12.42     |
| RDS storage gp2     | 20 GB                           | ~$2.30      |
| S3 — photos bucket  | 10 GB photos                    | ~$0.23      |
| S3 requests         | 100K PUT + 1M GET               | ~$0.05      |
| Data transfer out   | ~5 GB/mo                        | ~$0.45      |
| Tailscale           | Personal plan (operator VPN)    | $0.00       |
| **Total**           |                                 | **~$39/mo** |

Not included: CloudFront, CloudWatch logs and alarms, the two Route 53 health checks and the hosted zone. The S3 and transfer rows assume small volumes and should be checked against the bill.

---

## Recovery

RDS and S3 survive the loss of the instance. Pairings, certificates and the Tailscale identity do not, unless the volume or a snapshot of it survives. There are no scheduled snapshots of the instance; that would be the cheapest improvement here.

**If the host is only unreachable**, reboot it from the EC2 console. Containers come back by themselves.

**If it must be replaced:**

1. Replace the instance with Terraform, which also moves the Elastic IP. DNS does not change
2. Update the `EC2_INSTANCE_ID` GitHub secret
3. Follow steps 5 to 8 of [First-time setup](#first-time-setup): prepare the host, issue the certificate, deploy, schedule renewal
4. Create a new `TS_AUTHKEY` before that deploy
5. Pair the WhatsApp numbers again in the WAHA dashboard

Beers posted while the numbers are unpaired may be lost.

**If data was damaged**, restore RDS to a point in time from the last 7 days. That creates a new instance with a new endpoint, so `/omb/DATABASE_URL` has to be updated and deployed.

This procedure has not been rehearsed.

---

## First-time setup

For building the whole stack from nothing.

**1. Terraform state**, with AWS credentials that have administrator access:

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

**2. Terraform.** The Route 53 zone and `/omb/ALERT_EMAIL` must already exist. `alerts.tf` looks up the running instance and database, so on an empty account create those first:

```bash
cd infra
cp terraform.tfvars.example terraform.tfvars   # then set db_password
terraform init
terraform apply -target=aws_eip.app -target=aws_db_instance.postgres
terraform apply
```

Click the confirmation link in the email from AWS.

**3. Parameters.** Create everything marked "Yes" under [Secrets and configuration](#secrets-and-configuration), and `TS_AUTHKEY` from the [Tailscale setup](#one-time-setup).

**4. GitHub secrets.** Set the two listed in the same section.

**5. Prepare the host.** Open a shell:

```bash
aws ssm start-session --region us-east-1 --target <instance id>
```

Install Docker Engine with the Compose plugin from [Docker's own repository](https://docs.docker.com/engine/install/ubuntu/) (`docker-compose.yml` needs Compose 2.23.1 or newer), and the AWS CLI, which the deploy uses. If the GHCR packages are private, also log Docker in to `ghcr.io` as root.

**6. First certificate.** nginx does not start without a certificate, so issue the first one before it runs, with certbot answering on port 80 itself:

```bash
sudo docker run --rm -p 80:80 \
  -v onemillionbeers_certbot-certs:/etc/letsencrypt \
  certbot/certbot certonly --standalone \
  -d onemillionbeers.co.za -d www.onemillionbeers.co.za
```

**7. Deploy.** Rerun the latest Deploy workflow in GitHub, or push to `main`.

**8. Certificate renewal.** The certificate now has to be renewed through the running nginx. Switch it to that method once:

```bash
cd /opt/onemillionbeers
sudo docker compose --env-file .env --env-file .env.sha run --rm certbot certonly \
  --webroot --webroot-path=/var/www/certbot --force-renewal \
  -d onemillionbeers.co.za -d www.onemillionbeers.co.za
```

Then schedule it twice a month. Certbot renews only when less than 30 days remain:

```bash
(sudo crontab -l 2>/dev/null; echo "0 3 1,15 * * cd /opt/onemillionbeers && docker compose run --rm certbot renew --cert-name onemillionbeers.co.za && docker exec onemillionbeers-nginx-1 nginx -s reload") | sudo crontab -
```

**9. Pair a WhatsApp number** in the [WAHA dashboard](#waha-dashboard-operator).

**10. Check** that:

- `https://onemillionbeers.co.za/api/health` and `/health` return `{"status":"ok"}`
- `https://www.onemillionbeers.co.za` redirects to the apex
- `https://onemillionbeers.co.za/api/v1/internal/beer-log` returns 404
- A photo posted in a group appears on the site, and disappears when its message is deleted

---

## Database access (operator)

The database has no public endpoint. `pnpm db:tunnel` opens a port forward through the instance over SSM, with nothing exposed and no SSH key. Prerequisites and the read-only `analytics` role, which is the right one for queries, are in [`DEVELOPMENT.md`](DEVELOPMENT.md#analytics-access-production-database).

In a GUI client such as DBeaver, connect to host `localhost`, port `15432`, database `omb`, with SSL mode `require` and no SSH tunnel, while `pnpm db:tunnel` is running.

The `omb` user can change and delete anything. Its password is in the connection string:

```bash
aws ssm get-parameter --name /omb/DATABASE_URL --with-decryption --region us-east-1 \
  --query Parameter.Value --output text
```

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
