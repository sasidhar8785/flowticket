import React from 'react';
import { LegalTemplateNotice, legalOrgName, legalContactEmail, legalLastUpdated } from '@/components/common/LegalTemplateNotice';
import { useNavigate } from 'react-router';
import { Button } from "@/components/ui/button";
import { ArrowLeft, FileText, Shield, AlertTriangle, CreditCard, Scale, Ban, Mail } from "lucide-react";

export default function TermsOfService() {
  const navigate = useNavigate();
  const lastUpdated = legalLastUpdated;
  const companyName = legalOrgName;
  const contactEmail = legalContactEmail;

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="sticky top-0 z-50 w-full border-b bg-background/95 backdrop-blur">
        <div className="container mx-auto flex h-16 items-center justify-between px-4">
          <div className="flex items-center space-x-3">
            <Button variant="ghost" size="icon" onClick={() => navigate(-1)}>
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center">
              <span className="text-white font-bold text-sm">FT</span>
            </div>
            <span className="text-xl font-semibold">FlowTicket</span>
          </div>
          <Button variant="outline" onClick={() => navigate('/')}>
            Back to Home
          </Button>
        </div>
      </header>

      {/* Content */}
      <main className="container mx-auto max-w-4xl px-4 py-12">
        <LegalTemplateNotice />
        <div className="flex items-center gap-3 mb-8">
          <FileText className="h-10 w-10 text-primary" />
          <div>
            <h1 className="text-4xl font-semibold">Terms of Service</h1>
            <p className="text-muted-foreground">Last updated: {lastUpdated}</p>
          </div>
        </div>

        <div className="prose prose-gray dark:prose-invert max-w-none space-y-8">
          {/* Agreement */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Scale className="h-6 w-6 text-primary" />
              Agreement to Terms
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              These Terms of Service ("Terms") govern your access to and use of {companyName}'s enterprise ticketing and workflow management platform ("Service"). By accessing or using our Service, you agree to be bound by these Terms. If you disagree with any part of the terms, you may not access the Service.
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              If you are using the Service on behalf of an organization, you represent and warrant that you have the authority to bind that organization to these Terms.
            </p>
          </section>

          {/* Description of Service */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Description of Service</h2>
            <p className="text-muted-foreground leading-relaxed">
              {companyName} provides an enterprise-grade ticketing and workflow management platform that includes:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>Ticket management and tracking system</li>
              <li>Workflow automation engine</li>
              <li>Knowledge base management</li>
              <li>Configuration management database (CMDB)</li>
              <li>Analytics and reporting tools</li>
              <li>AI-powered intelligent features</li>
              <li>Multi-tenant architecture with data isolation</li>
              <li>Enterprise security features</li>
            </ul>
          </section>

          {/* Account Terms */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Shield className="h-6 w-6 text-primary" />
              Account Terms
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              To access our Service, you must:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>Be at least 18 years of age or the legal age of majority in your jurisdiction</li>
              <li>Provide accurate, complete, and current registration information</li>
              <li>Maintain the security of your account and password</li>
              <li>Accept responsibility for all activities that occur under your account</li>
              <li>Immediately notify us of any unauthorized use of your account</li>
            </ul>
            <p className="text-muted-foreground leading-relaxed mt-4">
              You may not use the Service if you are a competitor or for competitive analysis purposes without our prior written consent.
            </p>
          </section>

          {/* Subscription and Payment */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <CreditCard className="h-6 w-6 text-primary" />
              Subscription and Payment
            </h2>
            
            <h3 className="text-xl font-medium mt-6 mb-3">Subscription Plans</h3>
            <p className="text-muted-foreground leading-relaxed">
              We offer the following subscription tiers:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li><strong>Free:</strong> Limited features for evaluation purposes</li>
              <li><strong>Basic ($29/month):</strong> Core ticketing features for small teams</li>
              <li><strong>Premium ($79/month):</strong> Advanced features including automation and analytics</li>
              <li><strong>Enterprise ($199/month):</strong> Full platform access with unlimited users and premium support</li>
            </ul>

            <h3 className="text-xl font-medium mt-6 mb-3">Billing</h3>
            <p className="text-muted-foreground leading-relaxed">
              Subscriptions are billed in advance on a monthly or annual basis. All fees are non-refundable except as required by law or as explicitly stated in these Terms.
            </p>

            <h3 className="text-xl font-medium mt-6 mb-3">Feature Restrictions</h3>
            <p className="text-muted-foreground leading-relaxed">
              Access to certain features is restricted based on your subscription plan. Attempting to circumvent these restrictions is a violation of these Terms. Feature availability includes:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>User limits per tenant</li>
              <li>Storage limits</li>
              <li>API call limits</li>
              <li>Advanced feature access (SSO, advanced analytics, custom branding, etc.)</li>
            </ul>

            <h3 className="text-xl font-medium mt-6 mb-3">Upgrades and Downgrades</h3>
            <p className="text-muted-foreground leading-relaxed">
              You may upgrade or downgrade your subscription at any time. Upgrades take effect immediately with prorated billing. Downgrades take effect at the end of the current billing period.
            </p>
          </section>

          {/* Acceptable Use */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Ban className="h-6 w-6 text-primary" />
              Acceptable Use Policy
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              You agree not to use the Service to:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>Violate any applicable laws or regulations</li>
              <li>Infringe the intellectual property rights of others</li>
              <li>Transmit malware, viruses, or other harmful code</li>
              <li>Attempt to gain unauthorized access to other users' accounts or data</li>
              <li>Interfere with or disrupt the integrity or performance of the Service</li>
              <li>Use the Service for any illegal or unauthorized purpose</li>
              <li>Collect or harvest user information without consent</li>
              <li>Impersonate any person or entity</li>
              <li>Send spam or unsolicited messages through the platform</li>
              <li>Attempt to reverse engineer, decompile, or disassemble the Service</li>
            </ul>
          </section>

          {/* Data and Privacy */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Data and Privacy</h2>
            <h3 className="text-xl font-medium mt-4 mb-3">Your Data</h3>
            <p className="text-muted-foreground leading-relaxed">
              You retain ownership of all data you submit to the Service ("Your Data"). By using the Service, you grant us a limited license to use Your Data solely to provide and improve the Service.
            </p>

            <h3 className="text-xl font-medium mt-6 mb-3">Data Isolation</h3>
            <p className="text-muted-foreground leading-relaxed">
              Our multi-tenant architecture ensures complete data isolation between tenants. Your Data is never shared with or accessible by other tenants.
            </p>

            <h3 className="text-xl font-medium mt-6 mb-3">Data Export</h3>
            <p className="text-muted-foreground leading-relaxed">
              You may export Your Data at any time during your subscription period. Upon termination, we will provide a 30-day grace period to export your data before deletion.
            </p>

            <h3 className="text-xl font-medium mt-6 mb-3">Privacy Policy</h3>
            <p className="text-muted-foreground leading-relaxed">
              Our collection and use of personal information is governed by our <a href="/privacy" className="text-primary hover:underline">Privacy Policy</a>, which is incorporated into these Terms by reference.
            </p>
          </section>

          {/* Security */}
          <section id="security" className="bg-card rounded-lg p-6 border scroll-mt-24">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Shield className="h-6 w-6 text-primary" />
              Security
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              FlowTicket Enterprise implements comprehensive security measures to protect your data and ensure service integrity:
            </p>
            
            <h3 className="text-xl font-medium mt-6 mb-3">Infrastructure Security</h3>
            <ul className="list-disc pl-6 space-y-2 text-muted-foreground">
              <li>Data encrypted at rest (AES-256) and in transit (TLS 1.3)</li>
              <li>Multi-region deployment with automatic failover</li>
              <li>Regular penetration testing and vulnerability assessments</li>
              <li>DDoS protection and WAF (Web Application Firewall)</li>
            </ul>

            <h3 className="text-xl font-medium mt-6 mb-3">Access Controls</h3>
            <ul className="list-disc pl-6 space-y-2 text-muted-foreground">
              <li>Zero-Trust security model with continuous authentication</li>
              <li>Role-Based Access Control (RBAC) with granular permissions</li>
              <li>Multi-factor authentication (MFA) support</li>
              <li>Single Sign-On (SSO) with SAML 2.0 and OAuth 2.0</li>
              <li>Device fingerprinting and session risk scoring</li>
              <li>IP allowlisting and geofencing capabilities</li>
            </ul>

            <h3 className="text-xl font-medium mt-6 mb-3">Data Protection</h3>
            <ul className="list-disc pl-6 space-y-2 text-muted-foreground">
              <li>Complete tenant data isolation in multi-tenant environment</li>
              <li>Automatic data backup with point-in-time recovery</li>
              <li>Data retention policies configurable per tenant</li>
              <li>Secure data deletion upon account termination</li>
              <li>GDPR and CCPA compliance tools</li>
            </ul>

            <h3 className="text-xl font-medium mt-6 mb-3">Monitoring & Response</h3>
            <ul className="list-disc pl-6 space-y-2 text-muted-foreground">
              <li>24/7 security monitoring and incident response</li>
              <li>Real-time threat detection and behavioral analytics</li>
              <li>Comprehensive audit logging of all system activities</li>
              <li>Automated security alerting and escalation</li>
              <li>Regular security training for all personnel</li>
            </ul>

            <p className="text-muted-foreground leading-relaxed mt-6">
              For detailed security information or to request our security documentation, contact our security team at <a href={`mailto:${legalContactEmail}`} className="text-primary hover:underline">{legalContactEmail}</a>.
            </p>
          </section>

          {/* Audit Logging */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Audit and Compliance</h2>
            <p className="text-muted-foreground leading-relaxed">
              We maintain comprehensive audit logs of all system activities to ensure accountability and compliance:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>User authentication events</li>
              <li>Data access and modifications</li>
              <li>Administrative actions</li>
              <li>Security events</li>
              <li>Configuration changes</li>
            </ul>
            <p className="text-muted-foreground leading-relaxed mt-4">
              Audit logs are retained according to your subscription plan and applicable legal requirements. Enterprise customers can configure custom retention periods.
            </p>
          </section>

          {/* Intellectual Property */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Intellectual Property</h2>
            <p className="text-muted-foreground leading-relaxed">
              The Service and its original content (excluding Your Data), features, and functionality are and will remain the exclusive property of {companyName}. The Service is protected by copyright, trademark, and other laws. Our trademarks may not be used in connection with any product or service without our prior written consent.
            </p>
          </section>

          {/* Disclaimers */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <AlertTriangle className="h-6 w-6 text-yellow-500" />
              Disclaimers
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              THE SERVICE IS PROVIDED "AS IS" AND "AS AVAILABLE" WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NON-INFRINGEMENT.
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              We do not warrant that:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>The Service will meet your specific requirements</li>
              <li>The Service will be uninterrupted, timely, secure, or error-free</li>
              <li>The results obtained from using the Service will be accurate or reliable</li>
              <li>Any errors in the Service will be corrected</li>
            </ul>
          </section>

          {/* Limitation of Liability */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Limitation of Liability</h2>
            <p className="text-muted-foreground leading-relaxed">
              TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, {companyName.toUpperCase()} SHALL NOT BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES, INCLUDING WITHOUT LIMITATION, LOSS OF PROFITS, DATA, USE, GOODWILL, OR OTHER INTANGIBLE LOSSES, RESULTING FROM:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>Your access to or use of or inability to access or use the Service</li>
              <li>Any conduct or content of any third party on the Service</li>
              <li>Any content obtained from the Service</li>
              <li>Unauthorized access, use, or alteration of your transmissions or content</li>
            </ul>
            <p className="text-muted-foreground leading-relaxed mt-4">
              Our total liability shall not exceed the amount you paid us in the twelve (12) months prior to the claim.
            </p>
          </section>

          {/* Termination */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Termination</h2>
            <p className="text-muted-foreground leading-relaxed">
              We may terminate or suspend your account and access to the Service immediately, without prior notice or liability, for any reason, including breach of these Terms.
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              Upon termination:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>Your right to use the Service will immediately cease</li>
              <li>You will have 30 days to export Your Data</li>
              <li>We may delete Your Data after the grace period</li>
              <li>Any fees owed become immediately due</li>
            </ul>
          </section>

          {/* Governing Law */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Governing Law</h2>
            <p className="text-muted-foreground leading-relaxed">
              These Terms shall be governed by and construed in accordance with the laws of the jurisdiction in which {companyName} is incorporated, without regard to its conflict of law provisions.
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              Any disputes arising from these Terms or the Service shall be resolved through binding arbitration in accordance with applicable arbitration rules, except where prohibited by law.
            </p>
          </section>

          {/* Changes to Terms */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Changes to Terms</h2>
            <p className="text-muted-foreground leading-relaxed">
              We reserve the right to modify or replace these Terms at any time. If a revision is material, we will provide at least 30 days' notice prior to any new terms taking effect. What constitutes a material change will be determined at our sole discretion.
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              By continuing to access or use our Service after those revisions become effective, you agree to be bound by the revised terms.
            </p>
          </section>

          {/* Contact */}
          <section className="bg-primary/5 rounded-lg p-6 border border-primary/20">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Mail className="h-6 w-6 text-primary" />
              Contact Us
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              If you have any questions about these Terms, please contact us:
            </p>
            <ul className="list-none mt-4 space-y-2 text-muted-foreground">
              <li><strong>Email:</strong> <a href={`mailto:${contactEmail}`} className="text-primary hover:underline">{contactEmail}</a></li>
              <li><strong>Website:</strong> <a href="/" className="text-primary hover:underline">{window.location.host}</a></li>
            </ul>
          </section>
        </div>

        {/* Back to top */}
        <div className="mt-12 text-center">
          <Button variant="outline" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
            Back to Top
          </Button>
        </div>
      </main>

      {/* Footer */}
      <footer className="border-t py-8 mt-12">
        <div className="container mx-auto px-4 text-center text-muted-foreground text-sm">
          <p>© 2025 {companyName}. All rights reserved.</p>
        </div>
      </footer>
    </div>
  );
}
