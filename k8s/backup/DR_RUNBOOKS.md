# FlowTicket Disaster Recovery Runbooks

## 🚨 Emergency Contact Information

**Incident Commander**: [Name] - [Phone] - [Email]  
**Database Admin**: [Name] - [Phone] - [Email]  
**DevOps Lead**: [Name] - [Phone] - [Email]  
**PagerDuty**: https://your-org.pagerduty.com  
**Slack Channel**: #flowticket-incidents  

---

## 📋 Disaster Scenarios & Response

### **Scenario 1: Complete Database Loss (Primary Region)**

**RTO (Recovery Time Objective)**: 15 minutes  
**RPO (Recovery Point Objective)**: 5 minutes (WAL archiving)  

#### **Immediate Actions (0-5 minutes)**

1. **Declare Incident**
   ```bash
   # Alert team
   curl -X POST "${SLACK_WEBHOOK_URL}" -d '{"text":"🚨 DISASTER: Primary database lost. Activating DR procedure."}'
   
   # Create PagerDuty incident
   curl -X POST "https://events.pagerduty.com/v2/enqueue" \
     -H 'Content-Type: application/json' \
     -d '{"routing_key":"'${PAGERDUTY_KEY}'","event_action":"trigger","payload":{"summary":"Database DR Activation","severity":"critical"}}'
   ```

2. **Verify Standby Health**
   ```bash
   # Check standby is running
   kubectl get pods -n flowticket -l app=postgres-standby
   
   # Verify replication lag (should be <5 minutes)
   kubectl exec -n flowticket postgres-standby-0 -- psql -U flowticket_user -d flowticket -c \
     "SELECT now() - pg_last_xact_replay_timestamp() AS replication_lag;"
   ```

#### **Recovery Steps (5-15 minutes)**

3. **Promote Standby to Primary**
   ```bash
   # Execute promotion
   kubectl exec -n flowticket postgres-standby-0 -- /scripts/promote.sh
   
   # Verify promotion (should return 'f' for not in recovery)
   kubectl exec -n flowticket postgres-standby-0 -- psql -U flowticket_user -d flowticket -t -c \
     "SELECT pg_is_in_recovery();"
   ```

4. **Update DNS/Service Endpoints**
   ```bash
   # Point application to new primary
   kubectl patch service postgres -n flowticket -p \
     '{"spec":{"selector":{"app":"postgres-standby"}}}'
   
   # OR update ConfigMap
   kubectl edit configmap app-config -n flowticket
   # Change POSTGRES_HOST to postgres-standby.flowticket.svc.cluster.local
   ```

5. **Restart Application Services**
   ```bash
   # Rolling restart all microservices to pick up new DB endpoint
   kubectl rollout restart deployment -n flowticket
   
   # Monitor restart progress
   kubectl get pods -n flowticket -w
   ```

6. **Verify System Health**
   ```bash
   # Check API Gateway
   curl -f https://api.flowticket.yourdomain.com/health
   
   # Check database connectivity
   kubectl exec -n flowticket deployment/ticket-service -- \
     node -e "require('./shared/database').query('SELECT 1').then(() => console.log('DB OK'))"
   
   # Verify data integrity
   kubectl exec -n flowticket postgres-standby-0 -- psql -U flowticket_user -d flowticket -c \
     "SELECT COUNT(*) FROM tickets; SELECT COUNT(*) FROM users;"
   ```

#### **Post-Recovery Actions (15+ minutes)**

7. **Rebuild Primary in Original Region** (Non-urgent)
   ```bash
   # Deploy new primary from latest backup
   cd k8s/infrastructure
   kubectl apply -f postgres-statefulset.yaml
   
   # Configure as standby to new primary (role reversal)
   # ... (see Scenario 3)
   ```

8. **Update Monitoring & Documentation**
   - Update Grafana dashboard annotations
   - Document incident in post-mortem
   - Review and improve runbook

---

### **Scenario 2: Data Corruption Detected**

**RTO**: 30 minutes  
**RPO**: Up to 6 hours (last backup)  

#### **Steps**

1. **Assess Corruption Scope**
   ```bash
   # Check PostgreSQL logs
   kubectl logs -n flowticket postgres-0 --tail=1000 | grep -i error
   
   # Run integrity checks
   kubectl exec -n flowticket postgres-0 -- psql -U flowticket_user -d flowticket -c \
     "SELECT COUNT(*) FROM pg_stat_database WHERE datname='flowticket';"
   ```

2. **Determine Restore Point**
   ```bash
   # List available backups
   aws s3 ls s3://flowticket-backups/postgresql/ | grep flowticket_backup
   
   # Check backup timestamps
   aws s3 ls s3://flowticket-backups/postgresql/flowticket_backup_20251001_120000/
   ```

3. **Perform Point-in-Time Recovery**
   ```bash
   # Edit restore job with specific timestamp
   kubectl edit job postgres-restore -n flowticket
   # Set RESTORE_TYPE=timestamp
   # Set RESTORE_TIMESTAMP=20251001_120000
   
   # Execute restore
   kubectl create job --from=cronjob/postgres-restore postgres-restore-$(date +%s) -n flowticket
   
   # Monitor restore progress
   kubectl logs -f job/postgres-restore-... -n flowticket
   ```

4. **Verify Restoration**
   ```bash
   # Run validation queries
   kubectl exec -n flowticket postgres-0 -- psql -U flowticket_user -d flowticket <<EOF
   SELECT 'Tickets: ' || COUNT(*) FROM tickets;
   SELECT 'Users: ' || COUNT(*) FROM users;
   SELECT 'Last Ticket Created: ' || MAX(created_at) FROM tickets;
   EOF
   ```

---

### **Scenario 3: Backup Failure / Backup Corruption**

**RTO**: N/A (preventative)  
**Detection**: Weekly automated restore tests  

#### **Response to Failed Backup Test**

1. **Investigate Failure**
   ```bash
   # Check backup CronJob logs
   kubectl logs -n flowticket --selector=app=postgres-backup --tail=500
   
   # Verify S3 bucket access
   aws s3 ls s3://flowticket-backups/postgresql/
   
   # Check disk space on backup pod
   kubectl exec -n flowticket $(kubectl get pod -n flowticket -l app=postgres-backup -o name | head -1) -- df -h
   ```

2. **Trigger Manual Backup**
   ```bash
   # Create immediate backup job
   kubectl create job --from=cronjob/postgres-backup postgres-backup-manual-$(date +%s) -n flowticket
   
   # Monitor backup
   kubectl logs -f job/postgres-backup-manual-... -n flowticket
   ```

3. **Verify Backup Integrity**
   ```bash
   # Run manual restore test
   kubectl create job --from=cronjob/restore-test restore-test-manual-$(date +%s) -n flowticket
   
   # Check results
   kubectl logs -f job/restore-test-manual-... -n flowticket
   ```

4. **Update Team**
   - Notify in #flowticket-infrastructure
   - Update PagerDuty incident
   - Document root cause

---

### **Scenario 4: Multi-Region Failover (Complete Regional Outage)**

**RTO**: 20 minutes  
**RPO**: 5 minutes  

#### **Steps**

1. **Assess Regional Outage**
   ```bash
   # Check AWS service health
   curl https://status.aws.amazon.com/
   
   # Verify standby in secondary region (us-west-2)
   kubectl --context=us-west-2 get pods -n flowticket
   ```

2. **Activate Secondary Region**
   ```bash
   # Promote standby to primary (see Scenario 1, Step 3)
   
   # Update Route53 DNS to secondary region
   aws route53 change-resource-record-sets --hosted-zone-id Z123456 --change-batch '{
     "Changes": [{
       "Action": "UPSERT",
       "ResourceRecordSet": {
         "Name": "api.flowticket.yourdomain.com",
         "Type": "A",
         "AliasTarget": {
           "HostedZoneId": "Z789012",
           "DNSName": "secondary-alb-us-west-2.amazonaws.com",
           "EvaluateTargetHealth": true
         }
       }
     }]
   }'
   
   # Deploy application services in secondary region
   kubectl --context=us-west-2 apply -f k8s/services/
   ```

3. **Verify Failover**
   ```bash
   # Test API endpoint
   curl -f https://api.flowticket.yourdomain.com/health
   
   # Check DNS propagation
   dig api.flowticket.yourdomain.com
   
   # Monitor application logs
   kubectl --context=us-west-2 logs -f deployment/api-gateway -n flowticket
   ```

---

## 🧪 Regular Testing Schedule

### **Weekly**
- ✅ Automated restore test (Sunday 2:00 AM UTC)
- ✅ Verify backup uploads to S3
- ✅ Check replication lag on standby

### **Monthly**
- ✅ Full DR drill (promote standby, failover, restore primary)
- ✅ Review and update runbooks
- ✅ Test backup retention cleanup

### **Quarterly**
- ✅ Multi-region failover test
- ✅ Penetration testing of DR procedures
- ✅ Tabletop exercise with all stakeholders

---

## 📊 Key Metrics to Monitor

### **Backup Health**
- ✅ Backup success rate: >99.5%
- ✅ Backup completion time: <30 minutes
- ✅ Backup size trend: Monitor for anomalies
- ✅ S3 upload success: 100%

### **Replication Health**
- ✅ Replication lag: <5 minutes
- ✅ WAL shipping delay: <1 minute
- ✅ Standby connectivity: 100% uptime

### **Restore Testing**
- ✅ Weekly restore test success: 100%
- ✅ Restore completion time: <15 minutes
- ✅ Data integrity verification: Pass

---

## 🔧 Useful Commands

### **Backup Management**
```bash
# List all backups
aws s3 ls s3://flowticket-backups/postgresql/ --recursive

# Download specific backup
aws s3 sync s3://flowticket-backups/postgresql/flowticket_backup_20251001_120000/ ./local-backup/

# Verify backup checksum
cd ./local-backup
sha256sum -c flowticket_backup_20251001_120000_checksums.txt

# Calculate backup size
aws s3 ls s3://flowticket-backups/postgresql/ --recursive --summarize | grep "Total Size"
```

### **Database Inspection**
```bash
# Check replication status (on primary)
kubectl exec -n flowticket postgres-0 -- psql -U flowticket_user -d flowticket -x -c \
  "SELECT * FROM pg_stat_replication;"

# Check WAL files
kubectl exec -n flowticket postgres-0 -- psql -U flowticket_user -d flowticket -c \
  "SELECT pg_walfile_name(pg_current_wal_lsn());"

# View database size
kubectl exec -n flowticket postgres-0 -- psql -U flowticket_user -d flowticket -c \
  "SELECT pg_size_pretty(pg_database_size('flowticket'));"
```

### **Monitoring**
```bash
# Check backup CronJob schedule
kubectl get cronjobs -n flowticket

# View recent backup jobs
kubectl get jobs -n flowticket --sort-by=.metadata.creationTimestamp | grep backup

# Check last backup success
kubectl logs -n flowticket $(kubectl get pods -n flowticket -l app=postgres-backup --sort-by=.metadata.creationTimestamp | tail -1 | awk '{print $1}')
```

---

## 📞 Escalation Path

1. **Level 1**: On-call DevOps Engineer (PagerDuty)
2. **Level 2**: Database Administrator + DevOps Lead
3. **Level 3**: CTO + Infrastructure Team Lead
4. **Level 4**: CEO (for major outages)

**Escalation Criteria**:
- RTO exceeded by 50%
- Data loss detected
- Multiple failover attempts unsuccessful
- Regional outage affecting >50% users

---

## 📝 Post-Incident Checklist

- [ ] Document timeline of events
- [ ] Calculate actual RTO/RPO achieved
- [ ] Identify root cause
- [ ] Update runbooks with lessons learned
- [ ] Schedule post-mortem meeting
- [ ] Implement preventative measures
- [ ] Test improvements in staging
- [ ] Update team training materials
