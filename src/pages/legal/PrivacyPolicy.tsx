import React from 'react';
import { LegalTemplateNotice, legalOrgName, legalContactEmail, legalLastUpdated } from '@/components/common/LegalTemplateNotice';
import { useNavigate } from 'react-router';
import { Button } from "@/components/ui/button";
import { ArrowLeft, Shield, Mail, Lock, Database, Globe, Users, FileText } from "lucide-react";

export default function PrivacyPolicy() {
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
          <Shield className="h-10 w-10 text-primary" />
          <div>
            <h1 className="text-4xl font-semibold">Privacy Policy</h1>
            <p className="text-muted-foreground">Last updated: {lastUpdated}</p>
          </div>
        </div>

        <div className="prose prose-gray dark:prose-invert max-w-none space-y-8">
          {/* Introduction */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <FileText className="h-6 w-6 text-primary" />
              Introduction
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              {companyName} ("we," "our," or "us") is committed to protecting your privacy. This Privacy Policy explains how we collect, use, disclose, and safeguard your information when you use our enterprise ticketing and workflow management platform ("Service").
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              By accessing or using our Service, you agree to the collection and use of information in accordance with this Privacy Policy. If you do not agree with our policies and practices, please do not use our Service.
            </p>
          </section>

          {/* Information We Collect */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Database className="h-6 w-6 text-primary" />
              Information We Collect
            </h2>
            
            <h3 className="text-xl font-medium mt-6 mb-3">Personal Information</h3>
            <p className="text-muted-foreground leading-relaxed">
              We may collect personally identifiable information, including but not limited to:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>Name, email address, and contact information</li>
              <li>Organization/company name and job title</li>
              <li>Account credentials (securely hashed passwords)</li>
              <li>Billing information (processed securely through third-party payment processors)</li>
              <li>Profile information and preferences</li>
              <li>Interest sign-ups: if you fill in the &ldquo;interested&rdquo; form on our website we store the name, e-mail address and optional details you give us (company, role, team size, how you would run FlowTicket, a message) so we can contact you about FlowTicket. We store no IP address. Write to {contactEmail} and we delete your entry.</li>
            </ul>

            <h3 className="text-xl font-medium mt-6 mb-3">Usage Data</h3>
            <p className="text-muted-foreground leading-relaxed">
              We automatically collect certain information when you use our Service:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>IP address and device information</li>
              <li>Browser type and version</li>
              <li>Pages visited and features used</li>
              <li>Time and date of access</li>
              <li>Ticket and workflow data created within the platform</li>
            </ul>

            <h3 className="text-xl font-medium mt-6 mb-3">Tenant Data</h3>
            <p className="text-muted-foreground leading-relaxed">
              In our multi-tenant architecture, we store data submitted by users within their organization's tenant, including:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>Support tickets and their contents</li>
              <li>Workflow configurations and automation rules</li>
              <li>Knowledge base articles</li>
              <li>CMDB assets and configurations</li>
              <li>File attachments (with configurable size limits)</li>
            </ul>
          </section>

          {/* How We Use Your Information */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Users className="h-6 w-6 text-primary" />
              How We Use Your Information
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              We use the collected information for the following purposes:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li><strong>Service Provision:</strong> To operate, maintain, and provide the features of our Service</li>
              <li><strong>Communication:</strong> To send notifications, updates, and support messages</li>
              <li><strong>Analytics:</strong> To understand how users interact with our Service and improve user experience</li>
              <li><strong>Security:</strong> To detect, prevent, and address technical issues and security threats</li>
              <li><strong>Compliance:</strong> To comply with legal obligations and enforce our terms of service</li>
              <li><strong>AI Features:</strong> To power intelligent ticket routing, sentiment analysis, and predictive analytics (data is processed locally within your tenant)</li>
            </ul>
          </section>

          {/* Data Security */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Lock className="h-6 w-6 text-primary" />
              Data Security
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              We implement enterprise-grade security measures to protect your data:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li><strong>Encryption:</strong> All data is encrypted in transit (TLS 1.3) and at rest (AES-256)</li>
              <li><strong>Access Control:</strong> Role-based access control (RBAC) with principle of least privilege</li>
              <li><strong>Tenant Isolation:</strong> Complete data separation between tenants at the database level</li>
              <li><strong>Zero-Trust Architecture:</strong> Continuous authentication and device verification</li>
              <li><strong>Audit Logging:</strong> Comprehensive audit trails for all data access and modifications</li>
              <li><strong>Regular Security Audits:</strong> Periodic security assessments and penetration testing</li>
            </ul>
          </section>

          {/* Data Retention */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Data Retention</h2>
            <p className="text-muted-foreground leading-relaxed">
              We retain your personal information for as long as your account is active or as needed to provide you services. Enterprise customers can configure custom retention policies. Upon account termination:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>Personal data is deleted within 30 days</li>
              <li>Tenant data can be exported before deletion</li>
              <li>Backup data is purged within 90 days</li>
              <li>Anonymized analytics data may be retained indefinitely</li>
            </ul>
          </section>

          {/* Third-Party Services */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Globe className="h-6 w-6 text-primary" />
              Third-Party Services
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              We may use third-party services that collect, monitor, and analyze data:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li><strong>Payment Processors:</strong> For billing and subscription management</li>
              <li><strong>Email Services:</strong> For transactional and notification emails</li>
              <li><strong>Analytics:</strong> For usage metrics and performance monitoring</li>
              <li><strong>Cloud Infrastructure:</strong> For hosting and data storage</li>
            </ul>
            <p className="text-muted-foreground leading-relaxed mt-4">
              These third parties have access to your Personal Information only to perform these tasks on our behalf and are obligated not to disclose or use it for any other purpose.
            </p>
          </section>

          {/* Your Rights */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Your Rights</h2>
            <p className="text-muted-foreground leading-relaxed">
              Depending on your location, you may have the following rights:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li><strong>Access:</strong> Request a copy of the personal information we hold about you</li>
              <li><strong>Correction:</strong> Request correction of inaccurate personal information</li>
              <li><strong>Deletion:</strong> Request deletion of your personal information</li>
              <li><strong>Data Portability:</strong> Receive your data in a structured, machine-readable format</li>
              <li><strong>Objection:</strong> Object to processing of your personal information</li>
              <li><strong>Restriction:</strong> Request restriction of processing your personal information</li>
            </ul>
            <p className="text-muted-foreground leading-relaxed mt-4">
              To exercise any of these rights, please contact us at <a href={`mailto:${contactEmail}`} className="text-primary hover:underline">{contactEmail}</a>.
            </p>
          </section>

          {/* Cookies */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Cookies and Tracking</h2>
            <p className="text-muted-foreground leading-relaxed">
              We use cookies and similar tracking technologies to track activity on our Service. Cookies are files with a small amount of data which may include an anonymous unique identifier. You can instruct your browser to refuse all cookies or to indicate when a cookie is being sent.
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              We use the following types of cookies:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li><strong>Essential Cookies:</strong> Required for the Service to function (authentication, session management)</li>
              <li><strong>Preference Cookies:</strong> Remember your settings and preferences</li>
              <li><strong>Analytics Cookies:</strong> Help us understand how you use our Service</li>
            </ul>
          </section>

          {/* Children's Privacy */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Children's Privacy</h2>
            <p className="text-muted-foreground leading-relaxed">
              Our Service is not intended for use by children under the age of 16. We do not knowingly collect personally identifiable information from children under 16. If you are a parent or guardian and you are aware that your child has provided us with Personal Information, please contact us.
            </p>
          </section>

          {/* Changes to This Policy */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Changes to This Privacy Policy</h2>
            <p className="text-muted-foreground leading-relaxed">
              We may update our Privacy Policy from time to time. We will notify you of any changes by posting the new Privacy Policy on this page and updating the "Last updated" date at the top of this Privacy Policy. You are advised to review this Privacy Policy periodically for any changes.
            </p>
          </section>

          {/* Contact Us */}
          <section className="bg-primary/5 rounded-lg p-6 border border-primary/20">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Mail className="h-6 w-6 text-primary" />
              Contact Us
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              If you have any questions about this Privacy Policy, please contact us:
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
