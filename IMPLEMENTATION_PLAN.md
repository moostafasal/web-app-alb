# خطة التنفيذ التفصيلية — المشروع 01: Scalable Web Application with ALB and Auto Scaling

---

## 1. بطاقة المشروع (Project Overview Card)

| البند | التفاصيل |
|---|---|
| **اسم المشروع** | Scalable Web Application with ALB and Auto Scaling |
| **نوع المعمارية** | EC2-Based Multi-Tier Architecture |
| **المستوى** | مبتدئ – متوسط (Foundation Project) |
| **الزمن المتوقع للتنفيذ** | `3 – 4` ساعات |
| **التكلفة التقديرية للجلسة** | `~$1.50 – $3.00` (عند الحذف فور انتهاء الجلسة) |
| **الإقليم المستهدف (Region)** | `us-east-1` (N. Virginia) |
| **نطاقات امتحان SAA-C03** | Design Resilient Architectures · Design High-Performing Architectures · Design Secure Architectures |

---

## 2. المتطلبات الأساسية والتجهيز (Prerequisites)

1. **حساب AWS بصلاحيات إدارية (IAM Admin / Identity Center)** وتفعيل MFA — لا تستخدم حساب Root.
2. **أداة AWS CLI v2** مثبّتة ومهيّأة محلياً على جهازك (`aws configure` مع `us-east-1`).
3. **تنبيه ميزانية (AWS Budget)** بقيمة `$5 – $10` مفعّل قبل البدء.
4. **أدوات محلية مساعدة**: `curl`، متصفح ويب، وأداة رسم المعمارية ([draw.io](https://app.diagrams.net/) أو [Lucidchart](https://lucid.app/)).
5. **ملاحظة حول الدومين (Route 53)**:
   - إذا كان لديك Domain مسجل في Route 53، ستنشئ Hosted Zone وتربطه بـ CloudFront/ALB.
   - إذا لم يكن لديك Domain، يمكنك إنشاء **Public Hosted Zone** تجريبي لاختبار الإعدادات واختبار الاتصال مباشرة عبر DNS الخاص بـ **CloudFront** (`dxxxx.cloudfront.net`) و **ALB** (`xxx.us-east-1.elb.amazonaws.com`) دون شراء Domain فعلي.

---

## 3. تصميم المعمارية والمواصفات الفنية (Architecture & Technical Blueprint)

### أ. مخطط التدفق المعماري (Mermaid Diagram)

```mermaid
flowchart TD
    user["End User / Browser"] --> r53["Route 53 (Alias + Health Check)"]
    r53 --> cf["Amazon CloudFront (CDN & Cache)"]
    cf -->|"/static/*"| s3["S3 Bucket (Static Assets via OAC)"]
    cf -->|"Dynamic Traffic"| waf["AWS WAF (OWASP Top 10)"]
    waf --> alb["ALB (Public Subnets 10.0.1.0/24 & 10.0.2.0/24)"]
    alb -->|"HTTP 80"| asg["EC2 ASG (Private App Subnets 10.0.11.0/24 & 10.0.12.0/24)"]
    asg -->|"Outbound via NAT"| nat["NAT Gateway (Public Subnet)"]
    asg -->|"TCP 3306 / 5432"| rds1["RDS Multi-AZ Primary (10.0.21.0/24)"]
    rds1 <-->|"Sync Replication"| rds2["RDS Multi-AZ Standby (10.0.22.0/24)"]
    ssm["AWS Systems Manager (Session Manager)"] -.->|"HTTPS 443"| asg
    asg --> cw["CloudWatch (Metrics & Alarms)"]
    cw --> sns["Amazon SNS (Email Notifications)"]
```

### ب. مخطط الشبكة والـ Subnets (VPC `10.0.0.0/16`)

| الطبقة (Tier) | الـ Availability Zone | CIDR Block | الاسم المقترح | التوجيه (Route Table) |
|---|---|---|---|---|
| **Public Subnet 1** | `us-east-1a` | `10.0.1.0/24` | `p01-pub-az1` | `0.0.0.0/0 -> igw-p01` |
| **Public Subnet 2** | `us-east-1b` | `10.0.2.0/24` | `p01-pub-az2` | `0.0.0.0/0 -> igw-p01` |
| **Private App Subnet 1** | `us-east-1a` | `10.0.11.0/24` | `p01-app-az1` | `0.0.0.0/0 -> nat-az1` |
| **Private App Subnet 2** | `us-east-1b` | `10.0.12.0/24` | `p01-app-az2` | `0.0.0.0/0 -> nat-az1` (أو `nat-az2` في الإنتاج) |
| **Private DB Subnet 1** | `us-east-1a` | `10.0.21.0/24` | `p01-db-az1` | Local Only (`10.0.0.0/16`) — لا يوجد Route للإنترنت |
| **Private DB Subnet 2** | `us-east-1b` | `10.0.22.0/24` | `p01-db-az2` | Local Only (`10.0.0.0/16`) — لا يوجد Route للإنترنت |

### ج. تسلسل مجموعات الحماية (Security Group Chaining — Zero SSH Exposed)

| الـ Security Group | الـ Inbound Rules | الـ Outbound Rules |
|---|---|---|
| `sg-p01-alb` | `HTTP 80` و `HTTPS 443` من `0.0.0.0/0` (أو CloudFront Managed Prefix List لاحقاً) | `HTTP 80` إلى `sg-p01-app` فقط |
| `sg-p01-app` | `HTTP 80` (أو `8080`) من `sg-p01-alb` فقط (**منع Port 22 نهائياً!**) | `TCP 3306` (أو `5432`) إلى `sg-p01-db` + `HTTPS 443` إلى `0.0.0.0/0` (لـ SSM والتحديثات) |
| `sg-p01-db` | `TCP 3306` (MySQL) أو `5432` (PostgreSQL) من `sg-p01-app` فقط | افتراضي أو مقيّد بالـ VPC |

---

## 4. خطة التنفيذ المرحلية (Step-by-Step Implementation Phases)

### المرحلة 1: بناء الشبكة (VPC, Subnets, NAT Gateway, NACLs, Security Groups)
- **الهدف**: تأسيس بنية شبكة معزولة عبر 2 AZs تمنع الوصول المباشر للخوادم وقواعد البيانات من الإنترنت.
- **خطوات التنفيذ التفصيلية**:
  1. أنشئ VPC باسم `p01-vpc` بنطاق `10.0.0.0/16` مع تفعيل **DNS hostnames** و **DNS resolution**.
  2. أنشئ الـ 6 Subnets المحددة في الجدول أعلاه، ولا تفعّل `Auto-assign public IPv4` إلا في الـ Public Subnets فقط (أو اتركها معطّلة لأن الـ ALB فقط سيحمل Public IPs).
  3. أنشئ **Internet Gateway** (`p01-igw`) واربطه بالـ VPC.
  4. أنشئ **Elastic IP** و **NAT Gateway** واحد في `p01-pub-az1` (توفيراً للتكلفة في المعمل؛ مع التنويه أن الإنتاج يتطلب NAT Gateway في كل AZ لتفادي Single Point of Failure).
  5. أنشئ 3 **Route Tables**:
     - `p01-rt-public`: مربوط بـ `pub-az1` و `pub-az2`، يوجه `0.0.0.0/0` إلى `p01-igw`.
     - `p01-rt-app`: مربوط بـ `app-az1` و `app-az2`، يوجه `0.0.0.0/0` إلى `p01-nat-gw`.
     - `p01-rt-db`: مربوط بـ `db-az1` و `db-az2`، بدون أي مسار خارجي (Local فقط).
  6. أنشئ **Custom NACL** لطبقة قواعد البيانات (`p01-nacl-db`) تسمح فقط بـ `TCP 3306` (أو `5432`) من `10.0.11.0/24` و `10.0.12.0/24` والـ Ephemeral Ports (`1024-65535`) للعودة، وترفض أي ترافيك من `0.0.0.0/0`.
  7. أنشئ الـ 3 Security Groups (`sg-p01-alb`, `sg-p01-app`, `sg-p01-db`) وفق جدول الـ Chaining.
- **بوابة التحقق (Verification Gate)**:
  ```bash
  aws ec2 describe-subnets --filters "Name=cidr-block,Values=10.0.*" --query "Subnets[*].[Tags[?Key=='Name'].Value|[0],AvailabilityZone,CidrBlock]" --output table
  aws ec2 describe-nat-gateways --filter "Name=state,Values=available" --query "NatGateways[*].[NatGatewayId,State]" --output table
  ```
  تأكد من ظهور 6 Subnets وحالة NAT Gateway = `available`.

---

### المرحلة 2: الصلاحيات (IAM) وقاعدة البيانات (Amazon RDS Multi-AZ)
- **الهدف**: تجهيز هوية SSM لخوادم EC2 وإنشاء قاعدة بيانات Multi-AZ محمية في الـ Private DB Subnets.
- **خطوات التنفيذ التفصيلية**:
  1. أنشئ IAM Role باسم `p01-ec2-ssm-role` (Trusted Entity: `EC2`) وأرفق به السياسة المُدارة: `AmazonSSMManagedInstanceCore` (وسياسة قراءة أسرار/أو CloudWatch Agent إذا رغبت).
  2. أنشئ **DB Subnet Group** باسم `p01-db-subnet-group` يضم `p01-db-az1` و `p01-db-az2`.
  3. أنشئ قاعدة بيانات **Amazon RDS** (MySQL 8.0 أو PostgreSQL 16):
     - Deployment option: **Multi-AZ DB instance** (Primary + Synchronous Standby).
     - Instance class: `db.t3.micro` أو `db.t4g.micro`.
     - Storage: `20 GiB` GP3 مع تفعيل **Storage Encryption**.
     - Connectivity: لا تمنحها Public access (`Public access = No`)، اختر `p01-vpc` و `p01-db-subnet-group` و `sg-p01-db`.
     - احفظ اسم الـ Endpoint بعد التجهيز (مثال: `p01-db.xxxx.us-east-1.rds.amazonaws.com`).
- **بوابة التحقق (Verification Gate)**:
  ```bash
  aws rds describe-db-instances --db-instance-identifier p01-db --query "DBInstances[*].[DBInstanceStatus,MultiAZ,AvailabilityZone,SecondaryAvailabilityZone,Endpoint.Address]" --output table
  ```
  تأكد أن `DBInstanceStatus = available` وأن `MultiAZ = True` وموزّعة على منطقتين مختلفتين (`AZ` و `SecondaryAZ`).

---

### المرحلة 3: طبقة التطبيق (Launch Template, ALB, Target Group, Auto Scaling Group)
- **الهدف**: تشغيل خوادم تطبيق متطابقة خلف ALB مع فحص صحة وتوسّع تلقائي بدون أي SSH KeyPair.
- **خطوات التنفيذ التفصيلية**:
  1. أنشئ **Target Group** باسم `p01-tg-app` (Type: `Instances`, Protocol: `HTTP:80`, VPC: `p01-vpc`).
     - Health check path: `/health`، Healthy threshold: `2`، Interval: `15s`.
  2. أنشئ **Application Load Balancer** باسم `p01-alb`:
     - Scheme: **Internet-facing**، Subnets: `p01-pub-az1` و `p01-pub-az2`، SG: `sg-p01-alb`.
     - Listener `HTTP:80` يوجّه الترافيك إلى `p01-tg-app` (وإذا كان لديك شهادة ACM يمكنك إضافة `HTTPS:443` وإعادة توجيه `80 -> 443`).
  3. أنشئ **Launch Template** باسم `p01-lt-app`:
     - AMI: `Amazon Linux 2023` (يأتي مثبتاً عليه SSM Agent افتراضياً).
     - Instance Type: `t3.micro` (أو `t2.micro`).
     - Key Pair: **Don't include in launch template** (نعتمد كلياً على SSM Session Manager!).
     - Network: لا تضف Public IP، اختر `sg-p01-app`.
     - Advanced Details → IAM instance profile: `p01-ec2-ssm-role`، و **Metadata version**: `V2 only (token required)` (IMDSv2).
     - User Data (ضَع نسخة منه في `src/user-data.sh` أيضاً):
       - تثبيت `nginx` و `stress-ng` و `mariadb105` (أو `postgresql15`).
       - إنشاء صفحة `/` تعرض `Instance ID` و `AZ` (بجلب IMDSv2 token) وحالة الاتصال بقاعدة البيانات RDS.
       - إنشاء ملف `/usr/share/nginx/html/health` يُرجع `OK` مع كود `200`.
  4. أنشئ **Auto Scaling Group** باسم `p01-asg-app`:
     - Subnets: `p01-app-az1` و `p01-app-az2`، ربطه بـ `p01-tg-app`.
     - Health check type: **ELB + EC2**، Health check grace period: `120s`.
     - Capacity: `Desired = 2`, `Min = 2`, `Max = 4`.
     - **Scaling Policies**:
       - **Target Tracking**: `ASGAverageCPUUtilization` عند هدف `50%`.
       - **Step Scaling** (إضافية): عند تجاوز CPU `80%` لمدة دقيقتين، أضف `+2` instances فوراً.
- **بوابة التحقق (Verification Gate)**:
  - تأكد في Target Group أن الخادمين بحالة `healthy`.
  - نفّذ الطلب التالي عدة مرات للتأكد من توزيع Load Balancing بين AZ1 و AZ2:
    ```bash
    curl -s http://<ALB-DNS-NAME>/health
    curl -s http://<ALB-DNS-NAME>/
    ```
  - ادخل عبر **AWS Console → EC2 → Connect → Session Manager** على إحدى النسخ الخاصة وتأكد أن الاتصال ينجح رغم إغلاق Port 22.

---

### المرحلة 4: الحماية والتوزيع العالمي (AWS WAF + S3 Static Assets + CloudFront)
- **الهدف**: حماية ALB من هجمات الطبقة السابعة (OWASP Top 10) وتسريع الملفات الثابتة عبر CloudFront.
- **خطوات التنفيذ التفصيلية**:
  1. **AWS WAF**:
     - أنشئ Web ACL باسم `p01-waf-alb` (Resource type: **Regional resources**, Region: `us-east-1`).
     - اربطه بـ `p01-alb`.
     - أضف AWS Managed Rule Groups:
       - `AWSManagedRulesCommonRuleSet` (Core Rule Set — OWASP Top 10)
       - `AWSManagedRulesSQLiRuleSet` (حماية من SQL Injection)
       - قاعدة **Rate-based rule** (مثلاً حظر أي IP يتجاوز 300 طلب خلال 5 دقائق).
  2. **S3 Static Bucket + CloudFront**:
     - أنشئ S3 Bucket خاص باسم `p01-static-assets-<ACCOUNT_ID>` (تفعيل **Block All Public Access**). ارفع بداخله مجلد `static/` يحتوي على `logo.png` و `style.css`.
     - أنشئ **CloudFront Distribution**:
       - Origin 1: الـ ALB (`HTTP only` أو `HTTPS` إذا مفعّل، Cache policy: `CachingDisabled`، Origin request policy: `AllViewer` لتمرير الـ Headers والـ Host).
       - Origin 2: S3 Bucket باستخدام **Origin Access Control (OAC)** مع تحديث Bucket Policy تلقائياً.
       - Behavior لـ `/static/*`: يوجّه إلى S3 Origin مع `CachingOptimized`.
       - Behavior الافتراضي `Default (*)`: يوجّه إلى ALB Origin.
- **بوابة التحقق (Verification Gate)**:
  - اطلب ملفاً ثابتاً مرتين عبر CloudFront:
    ```bash
    curl -I https://<CLOUDFRONT-DOMAIN>/static/style.css
    ```
    في المرة الثانية يجب أن ترى `x-cache: Hit from cloudfront`.
  - أرسل طلب SQL Injection تجريبي عبر رابط الـ ALB:
    ```bash
    curl -i "http://<ALB-DNS-NAME>/?id=1%27%20OR%20%271%27=%271"
    ```
    يجب أن يُرجع كود `403 Forbidden`.

---

### المرحلة 5: التوجيه وفحص الصحة (Amazon Route 53)
- **الهدف**: ربط اسم النطاق بتوزيع CloudFront أو الـ ALB مع مراقبة مستمرة لصحة التطبيق.
- **خطوات التنفيذ التفصيلية**:
  1. إذا كان لديك Domain حقيقي، افتح Hosted Zone وأنشئ **Alias A Record** يشير إلى `CloudFront Distribution` (أو الـ ALB).
  2. أنشئ **Route 53 Health Check** يفحص `http://<ALB-DNS-NAME>:80/health` كل `30s` (Failure threshold: `3`).
  3. *(في حال عدم وجود Domain)*: أنشئ Hosted Zone خاص أو توثيقي وسجّل نفس الـ Health Check على Endpoint الـ ALB لتوثيق مراقبة التوافر في Console.
- **بوابة التحقق (Verification Gate)**:
  تأكد من تحول حالة Route 53 Health Check إلى **Healthy** عبر Console أو عبر:
  ```bash
  aws route53 get-health-check-status --health-check-id <HEALTH_CHECK_ID>
  ```

---

### المرحلة 6: المراقبة والتنبيهات (CloudWatch Dashboard, Alarms & SNS)
- **الهدف**: بناء لوحة متابعة مركزية وتنبيه فوري عبر البريد عند ارتفاع الحمل أو أخطاء الخادم.
- **خطوات التنفيذ التفصيلية**:
  1. أنشئ **SNS Topic** باسم `p01-ops-alerts` وأضف Subscription من نوع `Email` ثم أكّد رابط الاشتراك من بريدك.
  2. أنشئ **CloudWatch Alarms**:
     - `p01-alb-5xx-high`: عند تجاوز `HTTPCode_Target_5XX_Count >= 5` خلال دقيقتين → أرسل لـ `p01-ops-alerts`.
     - `p01-rds-cpu-high`: عند تجاوز CPU قاعدة البيانات `> 75%` → أرسل لـ `p01-ops-alerts`.
     - `p01-unhealthy-hosts`: عند `UnHealthyHostCount >= 1` في Target Group → أرسل لـ `p01-ops-alerts`.
  3. أنشئ **CloudWatch Dashboard** باسم `P01-WebApp-Operations` يضم Widgets لـ:
     - ALB `RequestCount` & `TargetResponseTime`
     - ASG `GroupInServiceInstances` & `CPUUtilization`
     - RDS `CPUUtilization` & `DatabaseConnections`
     - WAF `BlockedRequests` vs `AllowedRequests`
- **بوابة التحقق (Verification Gate)**:
  اختبر التنبيه بوضع أحد الـ Alarms في حالة `ALARM` يدوياً عبر CLI وتأكيد وصول رسالة البريد الإلكتروني:
  ```bash
  aws cloudwatch set-alarm-state --alarm-name p01-alb-5xx-high --state-value ALARM --state-reason "Testing SNS alert"
  ```

---

## 5. اختبارات شاملة ومحاكاة الأعطال (End-to-End Testing & Chaos/Failure Drills)

| # | الاختبار / المحاكاة | خطوات التنفيذ | النتيجة المتوقعة (Pass Criteria) |
|---|---|---|---|
| 1 | **Bastion-Free Access (SSM)** | اتصل بـ EC2 داخل `p01-app-az1` عبر Session Manager وتأكد أن `sg-p01-app` لا يفتح Port 22. | فتح Terminal داخل المتصفح والوصول إلى RDS عبر `mysql`/`psql` من داخل الـ Private Subnet. |
| 2 | **ASG Auto Scaling (Scale-Out)** | من داخل Session Manager نفّذ `stress-ng --cpu 2 --timeout 300s` على النسخ النشطة. | ارتفاع CPU فوق 50%، تشغيل Target Tracking Policy، وإضافة نسخ جديدة تلقائياً حتى 4 ثم Scale-In بعد انتهاء الحمل. |
| 3 | **Self-Healing (EC2 Termination)** | قم بعمل **Terminate** لأحد خوادم EC2 يدوياً من Console. | ALB يُخرج النسخة بسرعة (Graceful drain/Health check fail) و ASG يطلق بديلاً تلقائياً ليعود `Desired = 2`. |
| 4 | **RDS Multi-AZ Failover** | من RDS Console اختر **Actions → Reboot → Reboot with failover** وراقب تغيّر الـ AZ. | تحوّل الـ Primary إلى الـ AZ الأخرى خلال `~60–120 ثانية` واستعادة التطبيق للاتصال دون فقدان بيانات. |
| 5 | **WAF OWASP Block** | أرسل هجوم SQLi/XSS تجريبي لرابط الـ ALB. | استجابة `403 Forbidden` وتسجيل الطلب في **WAF Sampled Requests** و **CloudWatch BlockedRequests**. |

---

## 6. دليل رسم الـ Architecture Diagram (draw.io / Lucidchart)

1. افتح [app.diagrams.net](https://app.diagrams.net/) وأضف مكتبة **AWS Architecture Icons (AWS2024)**.
2. ارسم الصناديق التنظيمية (Containers) بهذا الترتيب من الخارج للداخل:
   - خارج الـ VPC (أعلى/يسار): **Users**, **Route 53**, **CloudFront**, **S3 Bucket (Static)**, **CloudWatch + SNS**, **AWS Systems Manager**.
   - **AWS Cloud** ← **Region (`us-east-1`)** ← **VPC (`10.0.0.0/16`)**.
   - عمودان لـ **Availability Zone A (`us-east-1a`)** و **Availability Zone B (`us-east-1b`)** متجاوران أفقياً.
   - داخل كل AZ ارسم 3 طبقات عمودية: **Public Subnet** (ALB + NAT GW) ← **Private App Subnet** (Auto Scaling Group span عبر العمودين) ← **Private DB Subnet** (RDS Primary في AZ1 و Standby في AZ2 مع سهم Sync Replication).
3. رقّم الأسهم (1: DNS, 2: CloudFront/WAF, 3: ALB→EC2, 4: EC2→RDS, 5: SSM/CloudWatch) وأرفق أسماء الـ CIDRs.
4. احفظ الملف المصدري والمصوّر في: `architecture/architecture-diagram.png`.

---

## 7. تحليل التكلفة وتنبيهات الـ Free Tier (Cost Breakdown & Savings Tips)

| المورد | التسعير التقريبي (`us-east-1`) | حالة Free Tier | نصائح التوفير |
|---|---|---|---|
| **NAT Gateway** | `~$0.045/hr` + `~$0.045/GB` | ❌ غير مشمول | استخدم NAT Gateway **واحداً** في المعمل بدلاً من 2، واحذفه فور الانتهاء. |
| **RDS Multi-AZ (`db.t3.micro`)** | `~$0.034/hr` (ضعف Single-AZ) | ❌ Multi-AZ غير مشمول | الـ Free Tier يشمل Single-AZ فقط؛ لذلك احذف RDS فور انتهاء الاختبارات. |
| **Application Load Balancer** | `~$0.0225/hr` + LCU | جزئي (750h للسنة الأولى) | احذفه مع التنظيف لتفادي استهلاك الحصة أو الرسوم بعد السنة الأولى. |
| **AWS WAF Web ACL** | `~$5.00/mo` + `~$1.00/rule/mo` | ❌ غير مشمول | يُحتسب بالتناسب النسبي (`Prorated` بالساعة إذا حُذف بسرعة)، احذف الـ Web ACL والـ Rules! |
| **EC2 (`t3.micro`) / CloudFront / S3 / SSM** | مجاني ضمن حدود Free Tier | ✅ مشمول غالباً | استخدم `t3.micro` ولا ترفع ملفات ضخمة لـ S3. |

---

## 8. خطة التنظيف وحذف الموارد بالترتيب الصحيح (Strict Teardown Order)

> ⚠️ احذف الموارد بهذا الترتيب العكسي بدقة حتى لا تبقى أي Elastic IPs أو Network Interfaces مدفوعة:

1. **CloudFront & S3**: قم بعمل Disable ثم Delete لـ CloudFront Distribution، ثم أفرغ (`Empty`) الـ S3 Bucket واحذفه.
2. **Route 53**: احذف الـ Health Check وأي Records أنشأتها.
3. **AWS WAF**: افصل الـ Web ACL عن الـ ALB أولاً ثم احذف الـ Web ACL والـ Rules.
4. **Compute (ASG & ALB)**:
   - اضبط `Desired/Min/Max` في `p01-asg-app` إلى `0` أو احذف الـ ASG مباشرة وانتظر إنهاء كل الـ EC2.
   - احذف `p01-alb` ثم `p01-tg-app` ثم `p01-lt-app`.
5. **Database (RDS)**: احذف `p01-db` (اختر **Skip final snapshot** أو احذف الـ Snapshot لاحقاً، وأزل علامة Deletion Protection إذا كانت مفعّلة) ثم احذف `p01-db-subnet-group`.
6. **Monitoring & IAM**: احذف CloudWatch Dashboard و Alarms و SNS Topic و IAM Role (`p01-ec2-ssm-role`).
7. **Networking (الخطوة الأهم للتكلفة)**:
   - احذف **NAT Gateway** وانتظر حتى تصبح حالته `Deleted` (يستغرق 1–2 دقيقة).
   - بعد حذف NAT Gateway، اذهب إلى **EC2 → Elastic IPs** واعمل **Release** للـ Elastic IP المرتبط به (إلا سيستمر احتساب رسم IP غير مستخدم!).
   - افصل واحذف `p01-igw` ثم احذف الـ VPC `p01-vpc` (سيحذف Subnets و Route Tables و Security Groups و NACLs تلقائياً).

---

## 9. تغطية Well-Architected Framework ونتائج التعلم (Learning Outcomes & SAA-C03 Mapping)

| نتيجة التعلم (من وثيقة Manara) | كيفية تحققها في المشروع وربطها بـ AWS Well-Architected |
|---|---|
| **تصميم VPCs و Subnets و Route Tables و NAT** | عزل الطبقات الثلاث بـ 6 Subnets و Route Tables مخصصة عبر 2 AZs (**Operational Excellence & Security**). |
| **بناء معمارية عالية التوافر (Multi-AZ)** | ALB + ASG في منطقتين مع RDS Multi-AZ المتزامن (**Reliability Pillar**). |
| **إعداد قواعد ALB و Target Group Health Checks** | مسار `/health` وفصل الترافيك الحي عن النسخ غير السليمة (**Reliability & Performance**). |
| **تطبيق Auto Scaling (Target Tracking + Step)** | الاستجابة المَرنة للضغط وتقليل الهدر عند هدوء الحمل (**Cost Optimization & Performance**). |
| **تأمين التطبيق عبر WAF و SGs و Private Subnets** | دفاع متدرج (Defense-in-Depth): Edge WAF + SG Chaining + DB NACL (**Security Pillar**). |
| **استخدام SSM Session Manager كبديل لـ Bastion** | تقليل سطح الهجوم وإغلاق Port 22 كلياً مع تدقيق الجلسات (**Security Pillar**). |

---

## 10. قائمة التسليم وسيناريو فيديو العرض (Manara Deliverables & 3–5 Min Demo Script)

### قائمة التسليم النهائية
- [ ] صورة المعمارية في `architecture/architecture-diagram.png`.
- [ ] تحديث `README.md` وإرفاق لقطات الشاشة (ALB, ASG, RDS Multi-AZ, WAF Blocked, CloudWatch Dashboard) داخل `docs/`.
- [ ] رفع المشروع على GitHub في مستودع عام (Public Repository).

### سيناريو فيديو العرض المقترح (3–5 دقائق)
1. **الدقيقة 0:00–1:00**: شرح الـ Architecture Diagram وتوزيع الـ 6 Subnets وعزل الـ DB والوصول بدون Bastion.
2. **الدقيقة 1:00–2:00**: فتح رابط CloudFront/ALB وعرض عمل الموقع واختبار `X-Cache: Hit` للملفات الثابتة، ثم فتح Session Manager داخل Console لإثبات إغلاق Port 22.
3. **الدقيقة 2:00–3:30**: استعراض اختبار `stress-ng` وتوسّع ASG على CloudWatch Dashboard، ثم إرسال هجوم SQLi وإظهار حظره من AWS WAF (`403`).
4. **الدقيقة 3:30–4:30**: إظهار RDS Multi-AZ Standby والـ Failover Event في السجلات، ثم تلخيص التكلفة والتنظيف.
