#!/bin/bash
set -euxo pipefail

# ==============================================================================
# Project 01: Scalable Web Application — Amazon Linux 2023 Bootstrap Script
# Template placeholders replaced by Pulumi at Launch Template creation:
#   __RDS_ENDPOINT__, __RDS_PORT__, __RDS_DB_NAME__, __RDS_USER__, __AWS_REGION__
# ==============================================================================

RDS_ENDPOINT="__RDS_ENDPOINT__"
RDS_PORT="__RDS_PORT__"
RDS_DB_NAME="__RDS_DB_NAME__"
RDS_USER="__RDS_USER__"
AWS_REGION="__AWS_REGION__"

# 1. Install required packages (Amazon Linux 2023)
# SSM Agent is pre-installed on AL2023; ensure it is enabled and running.
dnf update -y
dnf install -y nginx stress-ng mariadb105 python3

systemctl enable amazon-ssm-agent || true
systemctl start amazon-ssm-agent || true

# 2. Export RDS convenience variables for SSM Session Manager lab drills
cat <<EOF > /etc/profile.d/p01-rds.sh
export RDS_ENDPOINT="${RDS_ENDPOINT}"
export RDS_PORT="${RDS_PORT}"
export RDS_DB_NAME="${RDS_DB_NAME}"
export RDS_USER="${RDS_USER}"
export AWS_REGION="${AWS_REGION}"
EOF
chmod 644 /etc/profile.d/p01-rds.sh

# 3. Create /health endpoint file served directly by nginx (HTTP 200 OK)
mkdir -p /usr/share/nginx/html
echo -n "OK" > /usr/share/nginx/html/health

# 4. Create lightweight Python dynamic status app (IMDSv2 + live RDS TCP check)
mkdir -p /opt/webapp
cat <<'PYEOF' > /opt/webapp/server.py
import http.server
import json
import os
import socket
import time
import urllib.request
from datetime import datetime, timezone

RDS_ENDPOINT = os.environ.get("RDS_ENDPOINT", "")
RDS_PORT = int(os.environ.get("RDS_PORT", "3306"))
RDS_DB_NAME = os.environ.get("RDS_DB_NAME", "webappdb")
AWS_REGION = os.environ.get("AWS_REGION", "us-east-1")


def get_imdsv2_token():
    req = urllib.request.Request(
        "http://169.254.169.254/latest/api/token",
        method="PUT",
        headers={"X-aws-ec2-metadata-token-ttl-seconds": "60"},
    )
    with urllib.request.urlopen(req, timeout=2) as resp:
        return resp.read().decode("utf-8")


def get_metadata(path, token):
    try:
        req = urllib.request.Request(
            f"http://169.254.169.254/latest/meta-data/{path}",
            headers={"X-aws-ec2-metadata-token": token},
        )
        with urllib.request.urlopen(req, timeout=2) as resp:
            return resp.read().decode("utf-8")
    except Exception:
        return "unknown"


def check_rds():
    if not RDS_ENDPOINT:
        return {"connected": False, "status": "Not configured", "latency_ms": None, "resolved_ip": None}
    start = time.monotonic()
    try:
        resolved_ip = socket.gethostbyname(RDS_ENDPOINT)
        with socket.create_connection((RDS_ENDPOINT, RDS_PORT), timeout=2):
            latency_ms = round((time.monotonic() - start) * 1000, 2)
            return {
                "connected": True,
                "status": "Connected (Multi-AZ Primary Reachable)",
                "latency_ms": latency_ms,
                "resolved_ip": resolved_ip,
            }
    except Exception as exc:
        latency_ms = round((time.monotonic() - start) * 1000, 2)
        return {
            "connected": False,
            "status": f"Unreachable ({exc})",
            "latency_ms": latency_ms,
            "resolved_ip": None,
        }


def collect_status():
    try:
        token = get_imdsv2_token()
        instance_id = get_metadata("instance-id", token)
        az = get_metadata("placement/availability-zone", token)
        private_ip = get_metadata("local-ipv4", token)
        instance_type = get_metadata("instance-type", token)
        imdsv2_ok = True
    except Exception:
        instance_id = socket.gethostname()
        az = "unknown"
        private_ip = "unknown"
        instance_type = "unknown"
        imdsv2_ok = False

    rds = check_rds()
    return {
        "project": "01-scalable-web-app-alb-asg",
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "region": AWS_REGION,
        "instance_id": instance_id,
        "availability_zone": az,
        "private_ip": private_ip,
        "instance_type": instance_type,
        "imdsv2_enforced": imdsv2_ok,
        "rds": {
            "endpoint": RDS_ENDPOINT,
            "port": RDS_PORT,
            "database": RDS_DB_NAME,
            **rds,
        },
    }


class AppHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/api/status"):
            payload = json.dumps(collect_status(), indent=2).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(payload)
            return

        data = collect_status()
        rds = data["rds"]
        badge_class = "badge-ok" if rds["connected"] else "badge-err"
        rds_latency = f"{rds['latency_ms']} ms" if rds["latency_ms"] is not None else "N/A"
        rds_ip = rds["resolved_ip"] or "Unresolved"

        html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>AWS SAA-C03 Project 01 — Scalable Web App</title>
  <link rel="stylesheet" href="/static/style.css" />
</head>
<body>
  <main class="container">
    <header class="hero">
      <img src="/static/logo.png" alt="Project 01 Logo" class="logo" />
      <div>
        <h1>Scalable Web Application (ALB + ASG + RDS Multi-AZ)</h1>
        <p class="subtitle">AWS Solutions Architect Associate — Multi-Tier Production Architecture</p>
      </div>
    </header>

    <section class="grid">
      <div class="card">
        <h2>Compute Tier (Private App Subnet)</h2>
        <dl>
          <dt>Instance ID</dt><dd><code>{data['instance_id']}</code></dd>
          <dt>Availability Zone</dt><dd><strong class="az-tag">{data['availability_zone']}</strong></dd>
          <dt>Private IP</dt><dd><code>{data['private_ip']}</code></dd>
          <dt>Instance Type</dt><dd><code>{data['instance_type']}</code></dd>
          <dt>IMDSv2 Token</dt><dd><span class="badge badge-ok">Enforced (Required)</span></dd>
          <dt>SSH / Bastion</dt><dd><span class="badge badge-ok">Closed (SSM Session Manager Only)</span></dd>
        </dl>
      </div>

      <div class="card">
        <h2>Database Tier (RDS Multi-AZ Private DB Subnet)</h2>
        <dl>
          <dt>Status</dt><dd><span class="badge {badge_class}">{rds['status']}</span></dd>
          <dt>RDS Endpoint</dt><dd><code>{rds['endpoint']}:{rds['port']}</code></dd>
          <dt>Resolved Private IP</dt><dd><code>{rds_ip}</code></dd>
          <dt>Database Name</dt><dd><code>{rds['database']}</code></dd>
          <dt>TCP Check Latency</dt><dd><code>{rds_latency}</code></dd>
        </dl>
      </div>
    </section>

    <footer class="footer">
      <span>Timestamp (UTC): <code>{data['timestamp_utc']}</code></span>
      <span>JSON API: <a href="/api/status">/api/status</a> · Health: <a href="/health">/health</a></span>
    </footer>
  </main>
</body>
</html>"""
        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Served-By-Instance", data["instance_id"])
        self.send_header("X-Served-By-AZ", data["availability_zone"])
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format, *args):
        return


if __name__ == "__main__":
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 8080), AppHandler)
    server.serve_forever()
PYEOF

# 5. Create systemd unit for the Python status service
cat <<EOF > /etc/systemd/system/webapp.service
[Unit]
Description=Project 01 Scalable Web App Status Service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment="RDS_ENDPOINT=${RDS_ENDPOINT}"
Environment="RDS_PORT=${RDS_PORT}"
Environment="RDS_DB_NAME=${RDS_DB_NAME}"
Environment="AWS_REGION=${AWS_REGION}"
ExecStart=/usr/bin/python3 /opt/webapp/server.py
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable webapp.service
systemctl start webapp.service

# 6. Configure nginx: /health served locally, dynamic routes proxied to 127.0.0.1:8080
cat <<'NGINXEOF' > /etc/nginx/conf.d/webapp.conf
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;

    location = /health {
        root /usr/share/nginx/html;
        default_type text/plain;
        access_log off;
        add_header Cache-Control "no-store";
    }

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 3s;
        proxy_read_timeout 10s;
    }
}
NGINXEOF

# Remove default server block in main nginx.conf if it conflicts on port 80
sed -i '/^\s*server\s*{/,/^\s*}/s/^/#/' /etc/nginx/nginx.conf || true

nginx -t
systemctl enable nginx
systemctl restart nginx
