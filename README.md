# Scalable Web Application with ALB and Auto Scaling

**Architecture Category:** EC2-Based | **AWS SAA-C03 Domains:** Resilient Architectures, High-Performing Architectures, Secure Applications & Architectures | **Status:** Ready for Implementation

---

## Table of Contents

- [Solution Overview](#solution-overview)
- [Architecture Diagram](#architecture-diagram)
- [Key AWS Services](#key-aws-services)
- [Learning Outcomes](#learning-outcomes)
- [Repository Structure](#repository-structure)
- [Prerequisites](#prerequisites)
- [Deployment Overview](#deployment-overview)
- [Testing & Validation Summary](#testing--validation-summary)
- [Cost Estimation & Cleanup](#cost-estimation--cleanup)
- [Graduation Deliverables Checklist](#graduation-deliverables-checklist)

---

## Solution Overview

This project deploys a production-grade, highly available, and auto-scaling multi-tier web application on AWS. All compute instances run inside private subnets across two Availability Zones (`us-east-1a` and `us-east-1b`) within a custom-designed VPC, eliminating direct public internet exposure for backend workloads.

Incoming user traffic enters through Amazon Route 53 and Amazon CloudFront (which caches static assets at edge locations and accelerates delivery), passes through AWS WAF attached to an internet-facing Application Load Balancer (ALB) for OWASP Top 10 Layer 7 protection, and is distributed to an Auto Scaling Group (ASG) of EC2 instances. Persistent relational data resides in an Amazon RDS Multi-AZ database in isolated DB subnets with automated failover. Administrative access is strictly bastion-free via AWS Systems Manager Session Manager, while Amazon CloudWatch and Amazon SNS provide dashboards, threshold alarms, and operational alerts.

---

## Architecture Diagram

![Solution Architecture](./architecture/architecture-diagram.png)

```mermaid
flowchart TD
    user["End User / Browser"] --> r53["Amazon Route 53 (Alias + Health Check)"]
    r53 --> cf["Amazon CloudFront (Static Asset Caching)"]
    cf --> s3static["Amazon S3 (Static Assets via OAC)"]
    cf --> waf["AWS WAF (OWASP Top 10 Rules)"]
    waf --> alb["Application Load Balancer (Public Subnets - AZ1 & AZ2)"]
    alb --> asg["EC2 Auto Scaling Group (Private App Subnets - AZ1 & AZ2)"]
    asg --> nat["NAT Gateway (Egress for OS/Package Updates)"]
    asg --> rds_p["Amazon RDS Primary (Private DB Subnet - AZ1)"]
    rds_p <-->|"Synchronous Replication"| rds_s["Amazon RDS Standby (Private DB Subnet - AZ2)"]
    ssm["AWS Systems Manager (Session Manager - Bastion-Free)"] -.->|"HTTPS 443 Private/NAT"| asg
    asg --> cw["Amazon CloudWatch (Metrics, Logs & Alarms)"]
    cw --> sns["Amazon SNS (Email Alerts)"]
```

---

## Key AWS Services

| Service | Role in This Architecture |
|---|---|
| **Amazon VPC** | Custom `10.0.0.0/16` network across 2 AZs with Public, Private App, and Private DB subnets, NAT Gateways, Route Tables, Security Groups, and NACLs. |
| **EC2 + Auto Scaling** | Launch Template with IMDSv2, IAM instance profile, and User Data; ASG configured with Target Tracking (`CPUUtilization = 50%`) and Step Scaling policies. |
| **ALB + AWS WAF** | Layer 7 HTTP/HTTPS load balancing, `/health` target group checks, and Regional WAF Web ACL enforcing AWS Managed OWASP Top 10 rule groups. |
| **Amazon CloudFront** | Global CDN caching static assets (S3 origin via OAC) and forwarding dynamic API/web requests to the ALB origin. |
| **Amazon RDS Multi-AZ** | MySQL or PostgreSQL Multi-AZ deployment in isolated private DB subnets with automatic synchronous replication and sub-2-minute failover. |
| **Amazon Route 53** | Alias A record routing domain traffic to CloudFront/ALB with active health checks and DNS monitoring. |
| **AWS Systems Manager** | Session Manager (`AmazonSSMManagedInstanceCore`) enabling audited, shell-level access to private EC2 instances with zero SSH keys or Bastion hosts. |
| **CloudWatch + SNS** | Custom operational dashboard, CPU/5xx/RDS alarms, and SNS topic delivering real-time incident notifications via email. |

---

## Learning Outcomes

- Design VPCs with correct subnet, route table, and NAT Gateway configurations
- Build highly available architectures across multiple Availability Zones
- Configure ALB listener rules and target group health checks
- Implement Auto Scaling with target tracking and step scaling policies
- Secure applications with WAF, Security Groups, and private subnets
- Use Systems Manager Session Manager as a bastion-free access alternative

---

## Repository Structure

```text
01-scalable-web-app-alb-asg/
├── architecture/          # draw.io / Lucidchart source and exported architecture-diagram.png
├── docs/                  # Additional design notes, test evidence, and screenshots
├── iac/                   # Pure Pulumi TypeScript IaC (all 6 phases in one clean index.ts)
│   ├── index.ts           # Complete AWS infrastructure definition & stack outputs
│   ├── Pulumi.yaml        # Pulumi project definition
│   └── Pulumi.dev.yaml    # Default dev stack config (us-east-1)
├── src/
│   ├── user-data.sh       # EC2 Amazon Linux 2023 bootstrap (nginx, /health, IMDSv2 + RDS app)
│   └── static/            # Static assets uploaded to private S3 (style.css, logo.png)
├── IMPLEMENTATION_PLAN.md # Detailed Arabic/bilingual step-by-step execution guide
└── README.md              # GitHub-ready project documentation
```

---

## Prerequisites

- AWS Account with an IAM Admin user (MFA enabled, never use Root for labs)
- **Pulumi CLI** (`v3+`) and **Node.js** (`v18+`) installed
- AWS Zero-Spend or `$10/month` Budget alarm enabled
- Optional: A registered domain in Route 53

---

## Quick Start with Pulumi (Pure Pulumi — No External Scripts)

```powershell
cd iac
npm install

# 1. Login to local state backend (no Pulumi Cloud account needed)
pulumi login --local

# 2. Initialize stack
pulumi stack init dev

# 3. Store AWS credentials & settings directly in Pulumi secrets/config
pulumi config set aws:region us-east-1
pulumi config set --secret aws:accessKey YOUR_AWS_ACCESS_KEY_ID
pulumi config set --secret aws:secretKey YOUR_AWS_SECRET_ACCESS_KEY

# (Optional) Email for CloudWatch / SNS alerts
pulumi config set alertEmail your-email@example.com

# 4. Deploy all 6 phases (~10–15 min for RDS Multi-AZ + CloudFront)
pulumi up

# 5. Tear down everything cleanly when done
pulumi destroy
```

---

## Deployment Overview

Follow the complete, phase-by-phase build instructions and verification gates in **[`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md)**:

1. **Phase 1:** VPC, 6 Subnets (2 Public, 2 Private App, 2 Private DB), Internet Gateway, NAT Gateway(s), Route Tables, NACLs, and Chained Security Groups.
2. **Phase 2:** IAM Role (`AmazonSSMManagedInstanceCore`) & RDS Multi-AZ Deployment.
3. **Phase 3:** Launch Template, Application Bootstrap (`/health`), ALB, Target Group, and Auto Scaling Group.
4. **Phase 4:** AWS WAF Web ACL & Amazon CloudFront + S3 Static Assets Origin.
5. **Phase 5:** Amazon Route 53 Alias Routing & Health Checks.
6. **Phase 6:** CloudWatch Dashboard, Alarms, and SNS Email Notifications.

---

## Testing & Validation Summary

Full test procedures are documented in Section 5 of [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md):
- **Bastion-Free Access:** Connect to private EC2 via SSM Session Manager with port 22 closed everywhere.
- **ASG Elasticity & Self-Healing:** Generate CPU load using `stress-ng` to trigger scale-out, and terminate an instance to verify automatic replacement.
- **RDS Multi-AZ Failover:** Trigger `Reboot with failover` and verify application recovery to the promoted standby.
- **WAF Layer 7 Blocking:** Send simulated SQL injection (`?id=1' OR '1'='1`) and confirm `403 Forbidden`.
- **CloudFront Caching:** Verify `X-Cache: Hit from cloudfront` on static assets.

---

## Cost Estimation & Cleanup

- **Estimated Lab Session Cost (2–3 hours):** `~$1.50 – $3.00` (main drivers: NAT Gateway `~$0.045/hr`, RDS Multi-AZ instance hours, ALB `~$0.0225/hr`, WAF Web ACL).
- **Important:** Do NOT leave NAT Gateways, ALB, WAF, or RDS Multi-AZ running overnight. Follow the **Strict Teardown Order** in Section 8 of [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md) immediately after capturing screenshots/demo video.

---

## Graduation Deliverables Checklist

- [ ] Architecture diagram created with draw.io / Lucidchart and saved at `./architecture/architecture-diagram.png`
- [ ] Complete source/IaC files and screenshots committed to public GitHub repository
- [ ] Verification drills passed (SSM, ASG scale-out, RDS failover, WAF 403, CloudFront Cache Hit)
- [ ] Optional: Live URL or 3–5 minute demo walkthrough video recorded
- [ ] All paid AWS resources torn down cleanly and verified in Cost Explorer / Resource Explorer
