import React from 'react';
import { LegalTemplateNotice, legalOrgName, legalContactEmail, legalLastUpdated } from '@/components/common/LegalTemplateNotice';
import { useNavigate } from 'react-router';
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft, Shield, Globe, Database, Lock, Users, FileText, CheckCircle, Mail, Clock, AlertTriangle } from "lucide-react";

export default function GDPRCompliance() {
  const navigate = useNavigate();
  const lastUpdated = legalLastUpdated;
  const companyName = legalOrgName;
  const contactEmail = legalContactEmail;
  const dpoEmail = legalContactEmail;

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
        <div className="flex items-center gap-3 mb-4">
          <Globe className="h-10 w-10 text-primary" />
          <div>
            <h1 className="text-4xl font-semibold">GDPR Compliance</h1>
            <p className="text-muted-foreground">Last updated: {lastUpdated}</p>
          </div>
        </div>

        <Badge variant="outline" className="mb-8 px-3 py-1">
          <Shield className="h-4 w-4 mr-2" />
          EU General Data Protection Regulation Compliant
        </Badge>

        <div className="prose prose-gray dark:prose-invert max-w-none space-y-8">
          {/* Introduction */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <FileText className="h-6 w-6 text-primary" />
              Our Commitment to GDPR
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              {companyName} is committed to protecting the privacy and security of personal data in compliance with the General Data Protection Regulation (GDPR). This page outlines our approach to GDPR compliance and explains how we protect the rights of individuals whose data we process.
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              Whether you are a customer, end-user, or visitor, we take your data privacy seriously and have implemented comprehensive measures to ensure compliance.
            </p>
          </section>

          {/* Key GDPR Principles */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">GDPR Principles We Follow</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
              {[
                { title: "Lawfulness, Fairness & Transparency", desc: "We process data lawfully, fairly, and in a transparent manner" },
                { title: "Purpose Limitation", desc: "Data is collected for specified, explicit, and legitimate purposes" },
                { title: "Data Minimization", desc: "We only collect data that is necessary for the stated purpose" },
                { title: "Accuracy", desc: "We keep personal data accurate and up to date" },
                { title: "Storage Limitation", desc: "Data is kept only as long as necessary" },
                { title: "Integrity & Confidentiality", desc: "We ensure appropriate security of personal data" },
              ].map((principle, index) => (
                <div key={index} className="flex items-start gap-3 p-3 bg-muted/50 rounded-lg">
                  <CheckCircle className="h-5 w-5 text-green-500 mt-0.5 shrink-0" />
                  <div>
                    <h4 className="font-medium">{principle.title}</h4>
                    <p className="text-sm text-muted-foreground">{principle.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Your Rights Under GDPR */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Users className="h-6 w-6 text-primary" />
              Your Rights Under GDPR
            </h2>
            <p className="text-muted-foreground leading-relaxed mb-4">
              As a data subject, you have the following rights under the GDPR:
            </p>
            
            <div className="space-y-4">
              <div className="border-l-4 border-primary pl-4">
                <h3 className="font-semibold">Right to Access (Article 15)</h3>
                <p className="text-muted-foreground text-sm">
                  You have the right to obtain confirmation as to whether we process your personal data and access to that data.
                </p>
              </div>

              <div className="border-l-4 border-primary pl-4">
                <h3 className="font-semibold">Right to Rectification (Article 16)</h3>
                <p className="text-muted-foreground text-sm">
                  You have the right to have inaccurate personal data corrected without undue delay.
                </p>
              </div>

              <div className="border-l-4 border-primary pl-4">
                <h3 className="font-semibold">Right to Erasure / "Right to be Forgotten" (Article 17)</h3>
                <p className="text-muted-foreground text-sm">
                  You can request the deletion of your personal data in certain circumstances.
                </p>
              </div>

              <div className="border-l-4 border-primary pl-4">
                <h3 className="font-semibold">Right to Restriction of Processing (Article 18)</h3>
                <p className="text-muted-foreground text-sm">
                  You can request that we restrict the processing of your data in certain circumstances.
                </p>
              </div>

              <div className="border-l-4 border-primary pl-4">
                <h3 className="font-semibold">Right to Data Portability (Article 20)</h3>
                <p className="text-muted-foreground text-sm">
                  You have the right to receive your personal data in a structured, commonly used, and machine-readable format.
                </p>
              </div>

              <div className="border-l-4 border-primary pl-4">
                <h3 className="font-semibold">Right to Object (Article 21)</h3>
                <p className="text-muted-foreground text-sm">
                  You have the right to object to processing of your personal data based on legitimate interests.
                </p>
              </div>

              <div className="border-l-4 border-primary pl-4">
                <h3 className="font-semibold">Rights Related to Automated Decision Making (Article 22)</h3>
                <p className="text-muted-foreground text-sm">
                  You have the right not to be subject to decisions based solely on automated processing.
                </p>
              </div>
            </div>
          </section>

          {/* How to Exercise Your Rights */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Clock className="h-6 w-6 text-primary" />
              How to Exercise Your Rights
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              To exercise any of your GDPR rights, you can:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>Email our Data Protection Officer at <a href={`mailto:${dpoEmail}`} className="text-primary hover:underline">{dpoEmail}</a></li>
              <li>Use the data export feature in your account settings</li>
              <li>Submit a formal request through our support portal</li>
              <li>Contact us using the details at the bottom of this page</li>
            </ul>
            <p className="text-muted-foreground leading-relaxed mt-4">
              We will respond to all legitimate requests within <strong>one month</strong>. In complex cases or high-volume periods, this may be extended by up to two additional months, with notification.
            </p>
          </section>

          {/* Technical Measures */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Lock className="h-6 w-6 text-primary" />
              Technical & Organizational Measures
            </h2>
            <p className="text-muted-foreground leading-relaxed mb-4">
              We implement the following measures to protect your data:
            </p>
            
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 bg-muted/50 rounded-lg">
                <h4 className="font-medium mb-2">Encryption</h4>
                <ul className="text-sm text-muted-foreground space-y-1">
                  <li>• TLS 1.3 for data in transit</li>
                  <li>• AES-256 for data at rest</li>
                  <li>• Encrypted backups</li>
                </ul>
              </div>

              <div className="p-4 bg-muted/50 rounded-lg">
                <h4 className="font-medium mb-2">Access Control</h4>
                <ul className="text-sm text-muted-foreground space-y-1">
                  <li>• Role-based access control (RBAC)</li>
                  <li>• Multi-factor authentication</li>
                  <li>• Least privilege principle</li>
                </ul>
              </div>

              <div className="p-4 bg-muted/50 rounded-lg">
                <h4 className="font-medium mb-2">Data Isolation</h4>
                <ul className="text-sm text-muted-foreground space-y-1">
                  <li>• Multi-tenant architecture</li>
                  <li>• Database-level isolation</li>
                  <li>• Tenant-specific encryption keys</li>
                </ul>
              </div>

              <div className="p-4 bg-muted/50 rounded-lg">
                <h4 className="font-medium mb-2">Audit & Monitoring</h4>
                <ul className="text-sm text-muted-foreground space-y-1">
                  <li>• Comprehensive audit logging</li>
                  <li>• Real-time security monitoring</li>
                  <li>• Anomaly detection</li>
                </ul>
              </div>
            </div>
          </section>

          {/* Data Processing */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Database className="h-6 w-6 text-primary" />
              Data Processing Activities
            </h2>
            
            <h3 className="text-xl font-medium mt-4 mb-3">Legal Basis for Processing</h3>
            <p className="text-muted-foreground leading-relaxed">
              We process personal data under the following legal bases:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li><strong>Contract Performance:</strong> To provide our services as agreed</li>
              <li><strong>Legitimate Interests:</strong> For business operations, security, and service improvement</li>
              <li><strong>Consent:</strong> For marketing communications and optional features</li>
              <li><strong>Legal Obligation:</strong> To comply with applicable laws and regulations</li>
            </ul>

            <h3 className="text-xl font-medium mt-6 mb-3">Data Processing Agreement (DPA)</h3>
            <p className="text-muted-foreground leading-relaxed">
              For enterprise customers, we offer a Data Processing Agreement that includes:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>Standard Contractual Clauses (SCCs) for international transfers</li>
              <li>Sub-processor commitments</li>
              <li>Technical and organizational measures</li>
              <li>Breach notification procedures</li>
            </ul>
          </section>

          {/* International Transfers */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">International Data Transfers</h2>
            <p className="text-muted-foreground leading-relaxed">
              When we transfer personal data outside the European Economic Area (EEA), we ensure appropriate safeguards are in place:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li><strong>Adequacy Decisions:</strong> Transfers to countries with adequate data protection</li>
              <li><strong>Standard Contractual Clauses:</strong> EU-approved contractual protections</li>
              <li><strong>Binding Corporate Rules:</strong> For transfers within our corporate group</li>
            </ul>
            <p className="text-muted-foreground leading-relaxed mt-4">
              On-premise deployment options are available for customers who prefer to keep data within their own infrastructure and jurisdiction.
            </p>
          </section>

          {/* Data Breach Notification */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <AlertTriangle className="h-6 w-6 text-yellow-500" />
              Data Breach Notification
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              In the event of a personal data breach, we will:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li>Notify the relevant supervisory authority within <strong>72 hours</strong> where required</li>
              <li>Notify affected data subjects without undue delay when there is a high risk to their rights and freedoms</li>
              <li>Document all breaches, including facts, effects, and remedial actions taken</li>
              <li>Conduct post-incident analysis and implement preventive measures</li>
            </ul>
          </section>

          {/* Sub-processors */}
          <section className="bg-card rounded-lg p-6 border">
            <h2 className="text-2xl font-semibold mb-4">Sub-processors</h2>
            <p className="text-muted-foreground leading-relaxed">
              We use the following categories of sub-processors:
            </p>
            <ul className="list-disc pl-6 mt-2 space-y-2 text-muted-foreground">
              <li><strong>Cloud Infrastructure:</strong> For hosting and data storage</li>
              <li><strong>Payment Processing:</strong> For subscription billing</li>
              <li><strong>Email Services:</strong> For transactional emails</li>
              <li><strong>Analytics:</strong> For service improvement (anonymized data only)</li>
            </ul>
            <p className="text-muted-foreground leading-relaxed mt-4">
              All sub-processors are bound by data processing agreements and are required to maintain appropriate security measures. A complete list of sub-processors is available upon request.
            </p>
          </section>

          {/* Data Protection Officer */}
          <section className="bg-primary/5 rounded-lg p-6 border border-primary/20">
            <h2 className="text-2xl font-semibold mb-4 flex items-center gap-2">
              <Mail className="h-6 w-6 text-primary" />
              Data Protection Officer
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              We have appointed a Data Protection Officer (DPO) to oversee our data protection strategy and ensure compliance with GDPR. You can contact our DPO for any questions or concerns regarding your personal data:
            </p>
            <ul className="list-none mt-4 space-y-2 text-muted-foreground">
              <li><strong>DPO Email:</strong> <a href={`mailto:${dpoEmail}`} className="text-primary hover:underline">{dpoEmail}</a></li>
              <li><strong>General Privacy:</strong> <a href={`mailto:${contactEmail}`} className="text-primary hover:underline">{contactEmail}</a></li>
            </ul>
            <p className="text-muted-foreground leading-relaxed mt-4">
              You also have the right to lodge a complaint with a supervisory authority if you believe your data protection rights have been violated.
            </p>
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
