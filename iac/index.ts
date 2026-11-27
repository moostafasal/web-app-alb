import * as fs from "fs";
import * as path from "path";
import * as pulumi from "@pulumi/pulumi";
import * as aws from "@pulumi/aws";
import * as random from "@pulumi/random";

// ============================================================================
// Configuration
// ============================================================================
const config = new pulumi.Config();
const awsConfig = new pulumi.Config("aws");

const region = awsConfig.get("region") ?? "us-east-1";
const az1 = `${region}a`;
const az2 = `${region}b`;
const alertEmail = config.get("alertEmail"); // optional: pulumi config set alertEmail you@example.com
const domainName = config.get("domainName"); // optional: Route 53 custom domain
const hostedZoneId = config.get("hostedZoneId"); // optional: existing Route 53 Hosted Zone ID

const commonTags = {
    Project: "01-scalable-web-app-alb-asg",
    ManagedBy: "Pulumi",
    Environment: pulumi.getStack(),
};
const tags = (name: string) => ({ ...commonTags, Name: name });
const callerIdentity = aws.getCallerIdentityOutput({});

// ============================================================================
// Phase 1: VPC, 6 Subnets (2 AZs), IGW, NAT Gateway, Route Tables, NACL & SGs
// ============================================================================
const vpc = new aws.ec2.Vpc("p01-vpc", {
    cidrBlock: "10.0.0.0/16",
    enableDnsHostnames: true,
    enableDnsSupport: true,
    tags: tags("p01-vpc"),
});

// Public Subnets (ALB & NAT Gateway)
const pubAz1 = new aws.ec2.Subnet("p01-pub-az1", {
    vpcId: vpc.id,
    cidrBlock: "10.0.1.0/24",
    availabilityZone: az1,
    mapPublicIpOnLaunch: true,
    tags: tags("p01-pub-az1"),
});
const pubAz2 = new aws.ec2.Subnet("p01-pub-az2", {
    vpcId: vpc.id,
    cidrBlock: "10.0.2.0/24",
    availabilityZone: az2,
    mapPublicIpOnLaunch: true,
    tags: tags("p01-pub-az2"),
});

// Private App Subnets (EC2 Auto Scaling Group)
const appAz1 = new aws.ec2.Subnet("p01-app-az1", {
    vpcId: vpc.id,
    cidrBlock: "10.0.11.0/24",
    availabilityZone: az1,
    mapPublicIpOnLaunch: false,
    tags: tags("p01-app-az1"),
});
const appAz2 = new aws.ec2.Subnet("p01-app-az2", {
    vpcId: vpc.id,
    cidrBlock: "10.0.12.0/24",
    availabilityZone: az2,
    mapPublicIpOnLaunch: false,
    tags: tags("p01-app-az2"),
});

// Private DB Subnets (RDS Multi-AZ — no internet route)
const dbAz1 = new aws.ec2.Subnet("p01-db-az1", {
    vpcId: vpc.id,
    cidrBlock: "10.0.21.0/24",
    availabilityZone: az1,
    mapPublicIpOnLaunch: false,
    tags: tags("p01-db-az1"),
});
const dbAz2 = new aws.ec2.Subnet("p01-db-az2", {
    vpcId: vpc.id,
    cidrBlock: "10.0.22.0/24",
    availabilityZone: az2,
    mapPublicIpOnLaunch: false,
    tags: tags("p01-db-az2"),
});

// Internet Gateway & NAT Gateway (single NAT in AZ1 to keep lab costs low)
const igw = new aws.ec2.InternetGateway("p01-igw", {
    vpcId: vpc.id,
    tags: tags("p01-igw"),
});

const natEip = new aws.ec2.Eip("p01-nat-eip", {
    domain: "vpc",
    tags: tags("p01-nat-eip"),
});

const natGw = new aws.ec2.NatGateway("p01-nat-gw", {
    allocationId: natEip.id,
    subnetId: pubAz1.id,
    tags: tags("p01-nat-gw"),
}, { dependsOn: [igw] });

// Route Tables
const rtPublic = new aws.ec2.RouteTable("p01-rt-public", {
    vpcId: vpc.id,
    routes: [{ cidrBlock: "0.0.0.0/0", gatewayId: igw.id }],
    tags: tags("p01-rt-public"),
});
new aws.ec2.RouteTableAssociation("p01-rta-pub-az1", { subnetId: pubAz1.id, routeTableId: rtPublic.id });
new aws.ec2.RouteTableAssociation("p01-rta-pub-az2", { subnetId: pubAz2.id, routeTableId: rtPublic.id });

const rtApp = new aws.ec2.RouteTable("p01-rt-app", {
    vpcId: vpc.id,
    routes: [{ cidrBlock: "0.0.0.0/0", natGatewayId: natGw.id }],
    tags: tags("p01-rt-app"),
});
new aws.ec2.RouteTableAssociation("p01-rta-app-az1", { subnetId: appAz1.id, routeTableId: rtApp.id });
new aws.ec2.RouteTableAssociation("p01-rta-app-az2", { subnetId: appAz2.id, routeTableId: rtApp.id });

const rtDb = new aws.ec2.RouteTable("p01-rt-db", {
    vpcId: vpc.id,
    tags: tags("p01-rt-db"),
});
new aws.ec2.RouteTableAssociation("p01-rta-db-az1", { subnetId: dbAz1.id, routeTableId: rtDb.id });
new aws.ec2.RouteTableAssociation("p01-rta-db-az2", { subnetId: dbAz2.id, routeTableId: rtDb.id });

// Custom NACL on DB Subnets (only MySQL 3306 from App Subnets + Ephemeral return)
new aws.ec2.NetworkAcl("p01-nacl-db", {
    vpcId: vpc.id,
    subnetIds: [dbAz1.id, dbAz2.id],
    ingress: [
        { ruleNo: 100, protocol: "tcp", action: "allow", cidrBlock: "10.0.11.0/24", fromPort: 3306, toPort: 3306 },
        { ruleNo: 110, protocol: "tcp", action: "allow", cidrBlock: "10.0.12.0/24", fromPort: 3306, toPort: 3306 },
        { ruleNo: 120, protocol: "tcp", action: "allow", cidrBlock: "10.0.21.0/24", fromPort: 1024, toPort: 65535 },
        { ruleNo: 130, protocol: "tcp", action: "allow", cidrBlock: "10.0.22.0/24", fromPort: 1024, toPort: 65535 },
    ],
    egress: [
        { ruleNo: 100, protocol: "tcp", action: "allow", cidrBlock: "10.0.11.0/24", fromPort: 1024, toPort: 65535 },
        { ruleNo: 110, protocol: "tcp", action: "allow", cidrBlock: "10.0.12.0/24", fromPort: 1024, toPort: 65535 },
        { ruleNo: 120, protocol: "tcp", action: "allow", cidrBlock: "10.0.21.0/24", fromPort: 1024, toPort: 65535 },
        { ruleNo: 130, protocol: "tcp", action: "allow", cidrBlock: "10.0.22.0/24", fromPort: 1024, toPort: 65535 },
    ],
    tags: tags("p01-nacl-db"),
});

// Chained Security Groups (Zero SSH / Port 22 closed everywhere)
const albSg = new aws.ec2.SecurityGroup("sg-p01-alb", {
    name: "sg-p01-alb",
    description: "ALB SG: HTTP/HTTPS from internet, egress to App SG only",
    vpcId: vpc.id,
    tags: tags("sg-p01-alb"),
});
const appSg = new aws.ec2.SecurityGroup("sg-p01-app", {
    name: "sg-p01-app",
    description: "App SG: HTTP from ALB SG only, NO SSH (SSM Session Manager only)",
    vpcId: vpc.id,
    tags: tags("sg-p01-app"),
});
const dbSg = new aws.ec2.SecurityGroup("sg-p01-db", {
    name: "sg-p01-db",
    description: "DB SG: MySQL 3306 from App SG only",
    vpcId: vpc.id,
    tags: tags("sg-p01-db"),
});

new aws.vpc.SecurityGroupIngressRule("p01-alb-in-http", {
    securityGroupId: albSg.id, cidrIpv4: "0.0.0.0/0", ipProtocol: "tcp", fromPort: 80, toPort: 80,
});
new aws.vpc.SecurityGroupIngressRule("p01-alb-in-https", {
    securityGroupId: albSg.id, cidrIpv4: "0.0.0.0/0", ipProtocol: "tcp", fromPort: 443, toPort: 443,
});
new aws.vpc.SecurityGroupEgressRule("p01-alb-out-app", {
    securityGroupId: albSg.id, referencedSecurityGroupId: appSg.id, ipProtocol: "tcp", fromPort: 80, toPort: 80,
});

new aws.vpc.SecurityGroupIngressRule("p01-app-in-alb", {
    securityGroupId: appSg.id, referencedSecurityGroupId: albSg.id, ipProtocol: "tcp", fromPort: 80, toPort: 80,
});
new aws.vpc.SecurityGroupEgressRule("p01-app-out-db", {
    securityGroupId: appSg.id, referencedSecurityGroupId: dbSg.id, ipProtocol: "tcp", fromPort: 3306, toPort: 3306,
});
new aws.vpc.SecurityGroupEgressRule("p01-app-out-https", {
    securityGroupId: appSg.id, cidrIpv4: "0.0.0.0/0", ipProtocol: "tcp", fromPort: 443, toPort: 443,
});

new aws.vpc.SecurityGroupIngressRule("p01-db-in-app", {
    securityGroupId: dbSg.id, referencedSecurityGroupId: appSg.id, ipProtocol: "tcp", fromPort: 3306, toPort: 3306,
});
new aws.vpc.SecurityGroupEgressRule("p01-db-out-vpc", {
    securityGroupId: dbSg.id, cidrIpv4: "10.0.0.0/16", ipProtocol: "-1",
});

// ============================================================================
// Phase 2: IAM Role (SSM Session Manager) & Amazon RDS MySQL 8.0 Multi-AZ
// ============================================================================
const ec2Role = new aws.iam.Role("p01-ec2-ssm-role", {
    name: "p01-ec2-ssm-role",
    assumeRolePolicy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [{ Effect: "Allow", Principal: { Service: "ec2.amazonaws.com" }, Action: "sts:AssumeRole" }],
    }),
    tags: tags("p01-ec2-ssm-role"),
});

new aws.iam.RolePolicyAttachment("p01-ssm-core", {
    role: ec2Role.name,
    policyArn: "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore",
});
new aws.iam.RolePolicyAttachment("p01-cw-agent", {
    role: ec2Role.name,
    policyArn: "arn:aws:iam::aws:policy/CloudWatchAgentServerPolicy",
});

const ec2Profile = new aws.iam.InstanceProfile("p01-ec2-ssm-profile", {
    name: "p01-ec2-ssm-profile",
    role: ec2Role.name,
    tags: tags("p01-ec2-ssm-profile"),
});

const dbSubnetGroup = new aws.rds.SubnetGroup("p01-db-subnet-group", {
    name: "p01-db-subnet-group",
    subnetIds: [dbAz1.id, dbAz2.id],
    tags: tags("p01-db-subnet-group"),
});

const dbPassword = new random.RandomPassword("p01-db-password", {
    length: 20,
    special: true,
    overrideSpecial: "!#$%^&*()-_=+[]{}",
});

const db = new aws.rds.Instance("p01-db", {
    identifier: "p01-db",
    engine: "mysql",
    engineVersion: "8.0",
    instanceClass: "db.t3.micro",
    allocatedStorage: 20,
    storageType: "gp3",
    storageEncrypted: true,
    multiAz: true,
    dbName: "webappdb",
    username: "admin",
    password: dbPassword.result,
    publiclyAccessible: false,
    dbSubnetGroupName: dbSubnetGroup.name,
    vpcSecurityGroupIds: [dbSg.id],
    backupRetentionPeriod: 1,
    skipFinalSnapshot: true,
    deletionProtection: false,
    applyImmediately: true,
    tags: tags("p01-db"),
});

// ============================================================================
// Phase 3: Target Group (/health), ALB, Launch Template (IMDSv2) & ASG
// ============================================================================
const targetGroup = new aws.lb.TargetGroup("p01-tg-app", {
    name: "p01-tg-app",
    port: 80,
    protocol: "HTTP",
    targetType: "instance",
    vpcId: vpc.id,
    deregistrationDelay: 30,
    healthCheck: {
        path: "/health",
        protocol: "HTTP",
        healthyThreshold: 2,
        unhealthyThreshold: 2,
        interval: 15,
        timeout: 5,
        matcher: "200",
    },
    tags: tags("p01-tg-app"),
});

const alb = new aws.lb.LoadBalancer("p01-alb", {
    name: "p01-alb",
    internal: false,
    loadBalancerType: "application",
    securityGroups: [albSg.id],
    subnets: [pubAz1.id, pubAz2.id],
    tags: tags("p01-alb"),
});

const httpListener = new aws.lb.Listener("p01-alb-http-listener", {
    loadBalancerArn: alb.arn,
    port: 80,
    protocol: "HTTP",
    defaultActions: [{ type: "forward", targetGroupArn: targetGroup.arn }],
});

const al2023Ami = aws.ssm.getParameterOutput({
    name: "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64",
});

const rawUserData = fs.readFileSync(path.resolve(__dirname, "../src/user-data.sh"), "utf-8");
const userData = pulumi.all([db.address, db.port]).apply(([rdsHost, rdsPort]) =>
    Buffer.from(
        rawUserData
            .replace(/__RDS_ENDPOINT__/g, rdsHost)
            .replace(/__RDS_PORT__/g, String(rdsPort))
            .replace(/__RDS_DB_NAME__/g, "webappdb")
            .replace(/__RDS_USER__/g, "admin")
            .replace(/__AWS_REGION__/g, region),
        "utf-8",
    ).toString("base64"),
);

const launchTemplate = new aws.ec2.LaunchTemplate("p01-lt-app", {
    name: "p01-lt-app",
    imageId: al2023Ami.value,
    instanceType: "t3.micro",
    iamInstanceProfile: { arn: ec2Profile.arn },
    networkInterfaces: [{
        associatePublicIpAddress: "false",
        securityGroups: [appSg.id],
        deleteOnTermination: "true",
    }],
    metadataOptions: {
        httpEndpoint: "enabled",
        httpTokens: "required", // Strict IMDSv2
        httpPutResponseHopLimit: 1,
    },
    monitoring: { enabled: true },
    userData,
    tagSpecifications: [{ resourceType: "instance", tags: tags("p01-ec2-app") }],
    tags: tags("p01-lt-app"),
});

const asg = new aws.autoscaling.Group("p01-asg-app", {
    name: "p01-asg-app",
    vpcZoneIdentifiers: [appAz1.id, appAz2.id],
    targetGroupArns: [targetGroup.arn],
    healthCheckType: "ELB",
    healthCheckGracePeriod: 120,
    minSize: 2,
    desiredCapacity: 2,
    maxSize: 4,
    launchTemplate: { id: launchTemplate.id, version: "$Latest" },
    enabledMetrics: [
        "GroupMinSize",
        "GroupMaxSize",
        "GroupDesiredCapacity",
        "GroupInServiceInstances",
        "GroupTotalInstances",
    ],
    tags: [{ key: "Name", value: "p01-ec2-app", propagateAtLaunch: true }],
}, { dependsOn: [httpListener] });

// Target Tracking Policy: keep average CPU around 50%
new aws.autoscaling.Policy("p01-asg-cpu-target-tracking", {
    name: "p01-asg-cpu-target-tracking",
    autoscalingGroupName: asg.name,
    policyType: "TargetTrackingScaling",
    targetTrackingConfiguration: {
        predefinedMetricSpecification: { predefinedMetricType: "ASGAverageCPUUtilization" },
        targetValue: 50.0,
    },
});

// Step Scaling Policy: add +2 instances immediately when CPU > 80% for 2 minutes
const stepScalingPolicy = new aws.autoscaling.Policy("p01-asg-cpu-step-scale-out", {
    name: "p01-asg-cpu-step-scale-out",
    autoscalingGroupName: asg.name,
    policyType: "StepScaling",
    adjustmentType: "ChangeInCapacity",
    metricAggregationType: "Average",
    stepAdjustments: [{ metricIntervalLowerBound: "0", scalingAdjustment: 2 }],
});

new aws.cloudwatch.MetricAlarm("p01-asg-cpu-high-80", {
    name: "p01-asg-cpu-high-80",
    namespace: "AWS/EC2",
    metricName: "CPUUtilization",
    statistic: "Average",
    period: 60,
    evaluationPeriods: 2,
    threshold: 80,
    comparisonOperator: "GreaterThanThreshold",
    dimensions: { AutoScalingGroupName: asg.name },
    alarmActions: [stepScalingPolicy.arn],
});

// ============================================================================
// Phase 4: AWS WAF (OWASP + SQLi + Rate Limit), Private S3 (OAC) & CloudFront
// ============================================================================
const wafAcl = new aws.wafv2.WebAcl("p01-waf-alb", {
    name: "p01-waf-alb",
    scope: "REGIONAL",
    defaultAction: { allow: {} },
    visibilityConfig: {
        cloudwatchMetricsEnabled: true,
        metricName: "p01-waf-alb",
        sampledRequestsEnabled: true,
    },
    rules: [
        {
            name: "AWSManagedRulesCommonRuleSet",
            priority: 10,
            overrideAction: { none: {} },
            statement: { managedRuleGroupStatement: { vendorName: "AWS", name: "AWSManagedRulesCommonRuleSet" } },
            visibilityConfig: { cloudwatchMetricsEnabled: true, metricName: "p01-waf-common", sampledRequestsEnabled: true },
        },
        {
            name: "AWSManagedRulesSQLiRuleSet",
            priority: 20,
            overrideAction: { none: {} },
            statement: { managedRuleGroupStatement: { vendorName: "AWS", name: "AWSManagedRulesSQLiRuleSet" } },
            visibilityConfig: { cloudwatchMetricsEnabled: true, metricName: "p01-waf-sqli", sampledRequestsEnabled: true },
        },
        {
            name: "RateLimitPerIP",
            priority: 30,
            action: { block: {} },
            statement: { rateBasedStatement: { limit: 300, aggregateKeyType: "IP" } },
            visibilityConfig: { cloudwatchMetricsEnabled: true, metricName: "p01-waf-rate", sampledRequestsEnabled: true },
        },
    ],
    tags: tags("p01-waf-alb"),
});

new aws.wafv2.WebAclAssociation("p01-waf-alb-assoc", {
    resourceArn: alb.arn,
    webAclArn: wafAcl.arn,
});

// Private S3 Bucket for /static/* assets
const staticBucket = new aws.s3.BucketV2("p01-static-assets", {
    bucket: pulumi.interpolate`p01-static-assets-${callerIdentity.accountId}`,
    forceDestroy: true,
    tags: tags("p01-static-assets"),
});

new aws.s3.BucketPublicAccessBlock("p01-static-pab", {
    bucket: staticBucket.id,
    blockPublicAcls: true,
    blockPublicPolicy: true,
    ignorePublicAcls: true,
    restrictPublicBuckets: true,
});

const staticDir = path.resolve(__dirname, "../src/static");
new aws.s3.BucketObjectv2("p01-static-css", {
    bucket: staticBucket.id,
    key: "static/style.css",
    source: new pulumi.asset.FileAsset(path.join(staticDir, "style.css")),
    contentType: "text/css",
});
new aws.s3.BucketObjectv2("p01-static-logo", {
    bucket: staticBucket.id,
    key: "static/logo.png",
    source: new pulumi.asset.FileAsset(path.join(staticDir, "logo.png")),
    contentType: "image/png",
});

// CloudFront Distribution (S3 OAC for /static/*, ALB for dynamic traffic)
const oac = new aws.cloudfront.OriginAccessControl("p01-s3-oac", {
    name: "p01-s3-oac",
    originAccessControlOriginType: "s3",
    signingBehavior: "always",
    signingProtocol: "sigv4",
});

const distribution = new aws.cloudfront.Distribution("p01-cloudfront", {
    enabled: true,
    isIpv6Enabled: true,
    priceClass: "PriceClass_100",
    origins: [
        {
            originId: "alb-origin",
            domainName: alb.dnsName,
            customOriginConfig: {
                httpPort: 80,
                httpsPort: 443,
                originProtocolPolicy: "http-only",
                originSslProtocols: ["TLSv1.2"],
            },
        },
        {
            originId: "s3-static-origin",
            domainName: staticBucket.bucketRegionalDomainName,
            originAccessControlId: oac.id,
        },
    ],
    orderedCacheBehaviors: [{
        pathPattern: "/static/*",
        targetOriginId: "s3-static-origin",
        viewerProtocolPolicy: "redirect-to-https",
        allowedMethods: ["GET", "HEAD", "OPTIONS"],
        cachedMethods: ["GET", "HEAD"],
        compress: true,
        cachePolicyId: "658327ea-f89d-4fab-a63d-7e88639e58f6", // Managed-CachingOptimized
    }],
    defaultCacheBehavior: {
        targetOriginId: "alb-origin",
        viewerProtocolPolicy: "redirect-to-https",
        allowedMethods: ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"],
        cachedMethods: ["GET", "HEAD"],
        compress: true,
        cachePolicyId: "4135ea2d-6df8-44a3-9df3-4b5a84be39ad", // Managed-CachingDisabled
        originRequestPolicyId: "216adef6-5c7f-47e4-b989-5492eafa07d3", // Managed-AllViewer
    },
    restrictions: { geoRestriction: { restrictionType: "none" } },
    viewerCertificate: { cloudfrontDefaultCertificate: true },
    tags: tags("p01-cloudfront"),
});

new aws.s3.BucketPolicy("p01-static-bucket-policy", {
    bucket: staticBucket.id,
    policy: pulumi.all([staticBucket.arn, distribution.arn]).apply(([bucketArn, distArn]) =>
        JSON.stringify({
            Version: "2012-10-17",
            Statement: [{
                Effect: "Allow",
                Principal: { Service: "cloudfront.amazonaws.com" },
                Action: "s3:GetObject",
                Resource: `${bucketArn}/*`,
                Condition: { StringEquals: { "AWS:SourceArn": distArn } },
            }],
        }),
    ),
});

// ============================================================================
// Phase 5: Amazon Route 53 Health Check (+ Optional Custom Domain Alias)
// ============================================================================
const healthCheck = new aws.route53.HealthCheck("p01-alb-health-check", {
    fqdn: alb.dnsName,
    port: 80,
    type: "HTTP",
    resourcePath: "/health",
    failureThreshold: 3,
    requestInterval: 30,
    tags: tags("p01-alb-health-check"),
});

if (domainName && hostedZoneId) {
    new aws.route53.Record("p01-cloudfront-alias", {
        zoneId: hostedZoneId,
        name: domainName,
        type: "A",
        aliases: [{
            name: distribution.domainName,
            zoneId: distribution.hostedZoneId,
            evaluateTargetHealth: false,
        }],
    });
}

// ============================================================================
// Phase 6: SNS Alerts, CloudWatch Alarms & Operational Dashboard
// ============================================================================
const snsTopic = new aws.sns.Topic("p01-ops-alerts", {
    name: "p01-ops-alerts",
    tags: tags("p01-ops-alerts"),
});

if (alertEmail) {
    new aws.sns.TopicSubscription("p01-ops-email-sub", {
        topic: snsTopic.arn,
        protocol: "email",
        endpoint: alertEmail,
    });
}

new aws.cloudwatch.MetricAlarm("p01-alb-5xx-high", {
    name: "p01-alb-5xx-high",
    namespace: "AWS/ApplicationELB",
    metricName: "HTTPCode_Target_5XX_Count",
    statistic: "Sum",
    period: 60,
    evaluationPeriods: 2,
    threshold: 5,
    comparisonOperator: "GreaterThanOrEqualToThreshold",
    treatMissingData: "notBreaching",
    dimensions: { LoadBalancer: alb.arnSuffix },
    alarmActions: [snsTopic.arn],
});

new aws.cloudwatch.MetricAlarm("p01-rds-cpu-high", {
    name: "p01-rds-cpu-high",
    namespace: "AWS/RDS",
    metricName: "CPUUtilization",
    statistic: "Average",
    period: 60,
    evaluationPeriods: 2,
    threshold: 75,
    comparisonOperator: "GreaterThanThreshold",
    treatMissingData: "notBreaching",
    dimensions: { DBInstanceIdentifier: db.identifier },
    alarmActions: [snsTopic.arn],
});

new aws.cloudwatch.MetricAlarm("p01-unhealthy-hosts", {
    name: "p01-unhealthy-hosts",
    namespace: "AWS/ApplicationELB",
    metricName: "UnHealthyHostCount",
    statistic: "Maximum",
    period: 60,
    evaluationPeriods: 1,
    threshold: 1,
    comparisonOperator: "GreaterThanOrEqualToThreshold",
    treatMissingData: "notBreaching",
    dimensions: { LoadBalancer: alb.arnSuffix, TargetGroup: targetGroup.arnSuffix },
    alarmActions: [snsTopic.arn],
});

const dashboard = new aws.cloudwatch.Dashboard("P01-WebApp-Operations", {
    dashboardName: "P01-WebApp-Operations",
    dashboardBody: pulumi
        .all([alb.arnSuffix, asg.name, db.identifier, wafAcl.name])
        .apply(([albSuffix, asgName, dbId, wafName]) =>
            JSON.stringify({
                widgets: [
                    {
                        type: "metric", x: 0, y: 0, width: 12, height: 6,
                        properties: {
                            title: "ALB — RequestCount & TargetResponseTime",
                            region, period: 60, view: "timeSeries",
                            metrics: [
                                ["AWS/ApplicationELB", "RequestCount", "LoadBalancer", albSuffix, { stat: "Sum" }],
                                ["AWS/ApplicationELB", "TargetResponseTime", "LoadBalancer", albSuffix, { stat: "Average", yAxis: "right" }],
                            ],
                        },
                    },
                    {
                        type: "metric", x: 12, y: 0, width: 12, height: 6,
                        properties: {
                            title: "ASG — GroupInServiceInstances & CPUUtilization",
                            region, period: 60, view: "timeSeries",
                            metrics: [
                                ["AWS/AutoScaling", "GroupInServiceInstances", "AutoScalingGroupName", asgName],
                                ["AWS/EC2", "CPUUtilization", "AutoScalingGroupName", asgName, { yAxis: "right" }],
                            ],
                        },
                    },
                    {
                        type: "metric", x: 0, y: 6, width: 12, height: 6,
                        properties: {
                            title: "RDS Multi-AZ — CPUUtilization & DatabaseConnections",
                            region, period: 60, view: "timeSeries",
                            metrics: [
                                ["AWS/RDS", "CPUUtilization", "DBInstanceIdentifier", dbId],
                                ["AWS/RDS", "DatabaseConnections", "DBInstanceIdentifier", dbId, { yAxis: "right" }],
                            ],
                        },
                    },
                    {
                        type: "metric", x: 12, y: 6, width: 12, height: 6,
                        properties: {
                            title: "AWS WAF — BlockedRequests vs AllowedRequests",
                            region, period: 60, view: "timeSeries",
                            metrics: [
                                ["AWS/WAFV2", "BlockedRequests", "WebACL", wafName, "Region", region, "Rule", "ALL", { stat: "Sum" }],
                                ["AWS/WAFV2", "AllowedRequests", "WebACL", wafName, "Region", region, "Rule", "ALL", { stat: "Sum" }],
                            ],
                        },
                    },
                ],
            }),
        ),
});

// ============================================================================
// Stack Outputs
// ============================================================================
export const vpcId = vpc.id;
export const albUrl = pulumi.interpolate`http://${alb.dnsName}`;
export const albHealthUrl = pulumi.interpolate`http://${alb.dnsName}/health`;
export const cloudFrontUrl = pulumi.interpolate`https://${distribution.domainName}`;
export const cloudFrontStaticUrl = pulumi.interpolate`https://${distribution.domainName}/static/style.css`;
export const staticBucketName = staticBucket.bucket;
export const rdsEndpoint = db.address;
export const rdsPassword = pulumi.secret(dbPassword.result);
export const route53HealthCheckId = healthCheck.id;
export const snsTopicArn = snsTopic.arn;
export const cloudWatchDashboardUrl = pulumi.interpolate`https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#dashboards:name=${dashboard.dashboardName}`;
