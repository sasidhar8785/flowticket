/** Knowledge base: categories + articles (HTML content, as the editor stores it). */
import { TENANT_ID, uid, upsert, DAY, HOUR } from './lib.js';

const CATEGORIES = [
  { key: 'network', name: 'Network & VPN', color: '#2563eb', description: 'VPN, Wi-Fi and connectivity guides' },
  { key: 'accounts', name: 'Accounts & Access', color: '#7c3aed', description: 'Passwords, MFA and access requests' },
  { key: 'email', name: 'Email & Collaboration', color: '#0891b2', description: 'Outlook, Teams and file sharing' },
  { key: 'hardware', name: 'Hardware & Devices', color: '#ea580c', description: 'Laptops, printers, monitors and accessories' },
  { key: 'security', name: 'Security & Policies', color: '#dc2626', description: 'Phishing, device loss and company IT policies' },
];

const li = (items, tag) => `<${tag}>${items.map((i) => `<li>${i}</li>`).join('')}</${tag}>`;
const page = ({ intro, steps, notes, extra = '' }) =>
  `<p>${intro}</p>${steps ? `<h2>Steps</h2>${li(steps, 'ol')}` : ''}${extra}${notes ? `<h2>Good to know</h2>${li(notes, 'ul')}` : ''}<p>Still stuck? <a href="/tickets/new">Open a ticket</a> and mention this article.</p>`;

// views/helpful are plausible counts; ageDays = days since publication.
const ARTICLES = [
  { k: 'vpn-connect', cat: 'network', author: 'daniel', title: 'How to connect to the company VPN (Windows and macOS)', tags: ['vpn', 'remote-work', 'how-to'], views: 1480, up: 212, down: 9, age: 78,
    summary: 'Install the VPN client, sign in with MFA and verify that internal sites open.',
    html: page({ intro: 'The VPN gives you secure access to internal systems such as the intranet, file shares and SAP when you work outside the office.',
      steps: ['Open <strong>Company Portal</strong> and install <em>FlowTicket Secure Connect</em> (it may already be on your laptop).', 'Start the client and enter the gateway address <code>vpn.demo.flowticket.local</code>.', 'Sign in with your work email and approve the MFA prompt on your phone.', 'Wait for the status to show <strong>Connected</strong>, then open <code>https://intranet.demo.flowticket.local</code> to verify.'],
      notes: ['Microsoft 365 and Teams traffic bypasses the VPN (split tunnel) to keep video calls smooth.', 'Disconnect from the VPN while you are in the office.', 'If you see error 809, read <em>VPN error 809: what it means and how to fix it</em>.'] }) },
  { k: 'vpn-809', cat: 'network', author: 'daniel', title: 'VPN error 809: what it means and how to fix it', tags: ['vpn', 'troubleshooting', 'error-809'], views: 960, up: 148, down: 12, age: 45,
    summary: 'Error 809 means the tunnel could not be established - usually a firewall or router blocking IKE traffic.',
    html: page({ intro: 'Error 809 appears when the VPN client cannot negotiate the tunnel. It is almost always caused by a home router or hotel network that blocks UDP ports 500 and 4500.',
      steps: ['Restart the VPN client and your computer.', 'Switch to another network (for example your phone hotspot) and try again.', 'On a home router, enable <strong>IPsec passthrough</strong> or <strong>VPN passthrough</strong>.', 'Make sure you run client version 5.1.9 or newer (see About in the client).', 'If it still fails, export the diagnostics (<em>Help &gt; Export diagnostics</em>) and attach them to a ticket.'],
      notes: ['Version 5.2.1 had a known fragmentation bug and was withdrawn.', 'Corporate Wi-Fi in the office does not need the VPN.'] }) },
  { k: 'wifi', cat: 'network', author: 'daniel', title: 'Connect to the corporate Wi-Fi (Corp-Secure)', tags: ['wifi', 'network'], views: 640, up: 88, down: 4, age: 70,
    summary: 'How to join Corp-Secure with your work account and what to do for guests.',
    html: page({ intro: 'Use <strong>Corp-Secure</strong> for company laptops and <strong>Corp-Guest</strong> for visitors and personal devices.',
      steps: ['Select <em>Corp-Secure</em> from the list of networks.', 'Sign in with your work email and password. Managed laptops connect automatically via certificate.', 'Visitors: choose <em>Corp-Guest</em>, accept the terms and enter the code from reception.'],
      notes: ['Personal phones can use Corp-Guest only.', 'Report dead spots with the room name and time so we can check the access point.'] }) },
  { k: 'home-network', cat: 'network', author: 'daniel', title: 'Working from home: network checklist for stable video calls', tags: ['remote-work', 'teams', 'wifi'], views: 710, up: 120, down: 6, age: 60,
    summary: 'Seven quick checks that fix most choppy video calls from home.',
    html: page({ intro: 'Most video problems at home come from Wi-Fi congestion rather than the company network.',
      steps: ['Sit close to the router or use a network cable.', 'Close cloud-sync apps and large downloads during calls.', 'Switch the router to the 5 GHz band.', 'Restart the router if it has been on for weeks.', 'Run a speed test: you need at least 5 Mbps upload for HD video.', 'Turn off your camera when you only need to listen.', 'Check Teams under <em>Settings &gt; Devices</em> for the right microphone and speaker.'] }) },
  { k: 'pw-reset', cat: 'accounts', author: 'mei', title: 'Reset your password (self-service)', tags: ['password', 'account', 'self-service'], views: 2210, up: 340, down: 14, age: 85,
    summary: 'Reset a forgotten or expired password in two minutes without calling the service desk.',
    html: page({ intro: 'You can reset your own password at any time if you have registered for multi-factor authentication.',
      steps: ['Go to <code>https://passwordreset.demo.flowticket.local</code>.', 'Enter your work email address and solve the captcha.', 'Approve the verification on your registered phone.', 'Choose a new password that follows the password guidelines (14+ characters, no reuse of the last 12).', 'Sign in on your laptop while connected to the network or VPN to refresh the cached password.'],
      notes: ['Remove old passwords from phone mail apps to avoid immediate lockouts.', 'If self-service fails, open a ticket - we verify your identity before resetting it.'] }) },
  { k: 'mfa-phone', cat: 'accounts', author: 'mei', title: 'Set up multi-factor authentication (MFA) on a new phone', tags: ['mfa', 'authenticator', 'account'], views: 1730, up: 262, down: 11, age: 80,
    summary: 'Move your authenticator app to a new phone without being locked out.',
    html: page({ intro: 'Move your authenticator <strong>before</strong> you wipe the old phone if you can.',
      steps: ['Install <em>Microsoft Authenticator</em> on the new phone.', 'On the old phone open the app, choose <em>Settings &gt; Backup</em> and enable cloud backup.', 'On the new phone select <em>Restore from backup</em> and sign in with your personal recovery account.', 'Test by signing in to <code>https://portal.office.com</code>.'],
      notes: ['Lost the old phone already? Open a ticket marked <strong>MFA reset</strong>; we verify you on a short video call and issue a temporary access pass.', 'Never approve a prompt you did not trigger.'] }) },
  { k: 'access-request', cat: 'accounts', author: 'sofia', title: 'Request access to an application or shared drive', tags: ['access-request', 'how-to'], views: 880, up: 131, down: 7, age: 66,
    summary: 'How access requests work and what approval you need.',
    html: page({ intro: 'Access is granted through security groups. Each application has an owner who approves requests.',
      steps: ['Open a ticket with category <strong>Access &amp; Accounts</strong>.', 'Name the application or folder and the access level (read-only or contributor).', 'Add your manager as watcher so they can approve with one click.', 'You will receive a confirmation once the group membership is applied (usually within 4 business hours).'],
      notes: ['Sign out and in again so your new group membership is picked up.', 'Access to finance and HR data additionally needs data-owner approval.'] }) },
  { k: 'locked', cat: 'accounts', author: 'mei', title: 'Why your account got locked and how to unlock it', tags: ['account', 'password', 'lockout'], views: 1190, up: 175, down: 10, age: 55,
    summary: 'Accounts lock after 5 wrong attempts. Find out which device is the culprit.',
    html: page({ intro: 'Your account locks for 30 minutes after five failed sign-ins. Usually an old password stored on a phone or laptop keeps retrying.',
      steps: ['Wait 30 minutes or reset your password via self-service.', 'Update the password on your phone (Mail, Teams, VPN) and on mapped drives.', 'If it locks again within minutes, send us the time of the lock and we will identify the source device.'] }) },
  { k: 'new-joiner', cat: 'accounts', author: 'tom', title: 'New joiner guide: your first day IT checklist', tags: ['onboarding', 'joiner', 'getting-started'], views: 540, up: 97, down: 2, age: 74,
    summary: 'Everything you need to do on day one to get working with your laptop and accounts.',
    html: page({ intro: 'Welcome! Your manager has ordered your equipment and accounts. This is what to expect.',
      steps: ['Collect your laptop and accessories at the service desk (bring photo ID).', 'Sign in with the temporary password from your welcome message and set your own password.', 'Register MFA when prompted (Microsoft Authenticator).', 'Open Outlook and Teams and check that your calendar shows the induction sessions.', 'Install additional tools from <em>Company Portal</em>.'],
      notes: ['The service desk is on floor 1 or reachable via the ticket portal.', 'Read the acceptable use policy within your first week.'] }) },
  { k: 'outlook-sync', cat: 'email', author: 'demoagent', title: 'Fix Outlook that is stuck on "Updating inbox"', tags: ['outlook', 'email', 'troubleshooting'], views: 1020, up: 154, down: 8, age: 52,
    summary: 'Recreate your Outlook profile when mail stops syncing.',
    html: page({ intro: 'If webmail works but Outlook is stuck, the local profile is probably corrupted.',
      steps: ['Close Outlook completely (check Task Manager).', 'Open <em>Control Panel &gt; Mail &gt; Show Profiles</em> and click <strong>Add</strong>.', 'Create a new profile with your work email and set it as default.', 'Start Outlook; the first sync can take a few minutes.'],
      notes: ['Set <em>Mail to keep offline</em> to 6 months to keep the data file small.', 'Mac users: remove the account and add it again under <em>Outlook &gt; Settings &gt; Accounts</em>.'] }) },
  { k: 'shared-mailbox', cat: 'email', author: 'demoagent', title: 'Add a shared mailbox to Outlook', tags: ['outlook', 'mailbox', 'how-to'], views: 430, up: 62, down: 3, age: 40,
    summary: 'Shared mailboxes appear automatically; here is how to add one manually or send as it.',
    html: page({ intro: 'After you receive access, the mailbox appears automatically within an hour.',
      steps: ['In Outlook choose <em>File &gt; Account Settings &gt; Account Settings &gt; Change &gt; More Settings &gt; Advanced</em>.', 'Click <strong>Add</strong> and type the name of the shared mailbox.', 'To send as the mailbox choose <em>From</em> in a new message and enter its address.'] }) },
  { k: 'teams-audio', cat: 'email', author: 'tom', title: 'Teams: fix microphone, camera and audio problems', tags: ['teams', 'audio', 'troubleshooting'], views: 1310, up: 201, down: 13, age: 48,
    summary: 'A checklist for no sound, echo and missing camera in Microsoft Teams.',
    html: page({ intro: 'Check the basics first, then clear the Teams cache.',
      steps: ['Open <em>Settings &gt; Devices</em> and select the right microphone, speaker and camera.', 'Make a test call to verify audio levels.', 'Check <em>Windows Settings &gt; Privacy &gt; Microphone/Camera</em> allows desktop apps.', 'Quit Teams, delete the folder <code>%LocalAppData%\\Packages\\MSTeams_*\\LocalCache</code> and restart.'],
      notes: ['Use a headset to avoid echo.', 'Meeting rooms: use the touch panel instead of your laptop speakers.'] }) },
  { k: 'file-share', cat: 'email', author: 'sofia', title: 'Share large files securely with external partners', tags: ['sharing', 'onedrive', 'security'], views: 390, up: 58, down: 4, age: 35,
    summary: 'Use OneDrive secure links instead of emailing attachments.',
    html: page({ intro: 'Emailing attachments over 20 MB fails and is not secure. Use a OneDrive link with an expiry date.',
      steps: ['Right-click the file in OneDrive and choose <strong>Share</strong>.', 'Select <em>Specific people</em>, enter the partner\'s email and untick <em>Allow editing</em> if not needed.', 'Set an expiry date (max. 30 days) and send the link.'],
      notes: ['Never share files labelled <em>Confidential</em> outside the company without approval.'] }) },
  { k: 'new-laptop', cat: 'hardware', author: 'tom', title: 'Request a new laptop or accessories', tags: ['laptop', 'request', 'hardware'], views: 520, up: 71, down: 5, age: 62,
    summary: 'How to order standard equipment and what the lead times are.',
    html: page({ intro: 'Standard laptops are replaced every four years. Accessories (dock, monitor, headset) can be requested at any time.',
      steps: ['Open a ticket in the category <strong>Service Request</strong>.', 'Specify the item, reason and cost center.', 'Your manager approves the request.', 'Delivery takes 2-5 business days for stock items.'],
      notes: ['Devices are imaged with Autopilot and ready on first sign-in.', 'Return old equipment to the service desk for secure wiping.'] }) },
  { k: 'printer', cat: 'hardware', author: 'demoagent', title: 'Printer setup and common print problems', tags: ['printer', 'how-to', 'troubleshooting'], views: 1650, up: 233, down: 19, age: 82,
    summary: 'Add a network printer, release secure print jobs and clear stuck queues.',
    html: page({ intro: 'Printers are shared via the print server and use follow-me printing: jobs are released with your badge.',
      steps: ['Open <em>Settings &gt; Printers &amp; scanners &gt; Add</em> and enter <code>\\\\printsrv01</code>.', 'Select <em>Follow-Me-Print</em> and click <strong>Add device</strong>.', 'Print, walk to any printer and tap your badge to release the job.', 'Stuck queue? Open the print queue, <em>Cancel all documents</em>, then print again.'],
      notes: ['"Offline" on every computer usually means the print server needs a restart - report it with the printer name.'] }) },
  { k: 'battery', cat: 'hardware', author: 'demoagent', title: 'Laptop battery safety: what to do with a swollen battery', tags: ['battery', 'safety', 'laptop'], views: 310, up: 49, down: 1, age: 30,
    summary: 'Swollen batteries are a fire risk - stop using the device and bring it to the service desk.',
    html: page({ intro: 'A swollen battery lifts the trackpad or bends the case. It can catch fire.',
      steps: ['Shut down and unplug the laptop immediately.', 'Do not charge, press or puncture it.', 'Keep it away from flammable material.', 'Bring it to the service desk the same day - we replace it and migrate your data.'] }) },
  { k: 'dock', cat: 'hardware', author: 'tom', title: 'Docking station and external monitor troubleshooting', tags: ['monitor', 'dock', 'troubleshooting'], views: 580, up: 79, down: 6, age: 44,
    summary: 'Fix flickering and undetected monitors on docks.',
    html: page({ intro: 'Most dock issues are cable or firmware related.',
      steps: ['Unplug the dock power and the laptop cable, wait 30 seconds, reconnect.', 'Try a direct HDMI/DisplayPort cable to the laptop to isolate the dock.', 'Install the latest dock firmware from Company Portal.', 'Set the refresh rate to 60 Hz under <em>Display &gt; Advanced display</em>.'] }) },
  { k: 'phishing', cat: 'security', author: 'mei', title: 'How to spot and report a phishing email', tags: ['phishing', 'security', 'awareness'], views: 2480, up: 389, down: 8, age: 88,
    summary: 'Five red flags, and the one-click way to report suspicious email.',
    html: page({ intro: 'Phishing is the most common way attackers get in. When in doubt, do not click.',
      extra: '<h2>Red flags</h2><ul><li>Urgent or threatening language</li><li>Sender domain that is slightly wrong (<code>flowticket-support.co</code>)</li><li>Unexpected attachments or login pages</li><li>Requests for payment details or gift cards</li><li>Links whose real address differs from the text</li></ul>',
      steps: ['Do not click links or open attachments.', 'Use <strong>Report phishing</strong> in the Outlook ribbon.', 'If you already entered your password, change it immediately and open a ticket marked <strong>Security</strong>.'] }) },
  { k: 'aup', cat: 'security', author: 'marcus', title: 'Acceptable use and software installation policy', tags: ['policy', 'software', 'compliance'], views: 270, up: 34, down: 5, age: 72,
    summary: 'What you may install and how to request additional software.',
    html: page({ intro: 'Company devices are for business use with limited personal use. Software must come from Company Portal or be approved.',
      notes: ['Request unlisted software via a ticket; security reviews licence and vendor.', 'No cracked or unlicensed software, ever.', 'Do not store company data on personal cloud accounts.', 'Lost devices must be reported immediately.'] }) },
  { k: 'lost-device', cat: 'security', author: 'mei', title: 'Lost or stolen device: what to do in the first hour', tags: ['security', 'device', 'incident'], views: 360, up: 66, down: 1, age: 58,
    summary: 'Report it right away so we can lock and wipe the device remotely.',
    html: page({ intro: 'Speed matters: the sooner we know, the less data is at risk.',
      steps: ['Call the service desk (extension 4000) or open a ticket marked <strong>Critical</strong>.', 'We lock the device, revoke sessions and wipe it remotely if needed.', 'Change your password from another device.', 'Report theft to the police and send us the reference number.'] }) },
  { k: 'pw-guidelines', cat: 'security', author: 'mei', title: 'Password and passphrase guidelines', tags: ['password', 'policy'], views: 450, up: 83, down: 2, age: 68,
    summary: 'Use a long passphrase and a password manager - no forced changes needed.',
    html: page({ intro: 'Length beats complexity. A passphrase of four random words is stronger and easier to remember than <code>P@ssw0rd1!</code>.',
      notes: ['Minimum 14 characters.', 'Do not reuse passwords across services.', 'Use the company password manager for shared credentials.', 'MFA is mandatory for all accounts.'] }) },
  { k: 'win11', cat: 'hardware', author: 'tom', title: 'Windows 11 24H2 upgrade: preparation guide', tags: ['windows', 'upgrade'], status: 'draft', views: 0, up: 0, down: 0, age: 3,
    summary: 'Draft: what to do before the scheduled upgrade.',
    html: page({ intro: 'DRAFT - rollout dates are still to be confirmed with the infrastructure team.', steps: ['Back up local files to OneDrive.', 'Make sure at least 30 GB of disk space is free.', 'Keep the laptop connected to power and the network during the upgrade.'] }) },
  { k: 'dc-power', cat: 'network', author: 'daniel', title: 'Data center power failure: emergency procedure', tags: ['runbook', 'incident'], status: 'review', views: 0, up: 0, down: 0, age: 6,
    summary: 'Internal runbook awaiting review by the security team.',
    html: page({ intro: 'Runbook for the infrastructure on-call. Awaiting review.', steps: ['Confirm the outage with the facilities hotline.', 'Declare a major incident and open a bridge call.', 'Check UPS runtime and shut down non-critical hosts in the documented order.', 'Communicate status every 30 minutes on the status page.'] }) },
];

export async function seedKnowledgeBase(client, { users, now }) {
  // The KB service creates generic default categories on first use; replace them (only if unused) with ours.
  await client.query(
    `DELETE FROM kb_categories c WHERE c.tenant_id = $1 AND c.name IN ('General','Getting started','How-to guides','Troubleshooting','Billing and accounts')
       AND NOT EXISTS (SELECT 1 FROM kb_articles a WHERE a.category_id = c.id)`, [TENANT_ID]);
  const catIds = {};
  for (const [i, c] of CATEGORIES.entries()) {
    catIds[c.key] = uid(`kb:cat:${c.key}`);
    await upsert(client, 'kb_categories', { id: catIds[c.key], tenant_id: TENANT_ID, name: c.name, description: c.description, color: c.color, sort_order: i, is_active: true });
  }
  const names = { demoagent: 'Demo Agent', tom: 'Tom Nguyen', sofia: 'Sofia Alvarez', daniel: 'Daniel Okafor', mei: 'Mei Lin', marcus: 'Marcus Webb' };
  let published = 0; let drafts = 0;
  for (const a of ARTICLES) {
    const status = a.status || 'published';
    const publishedAt = new Date(now - a.age * DAY);
    await upsert(client, 'kb_articles', {
      id: uid(`kb:article:${a.k}`), tenant_id: TENANT_ID, title: a.title, content: a.html, summary: a.summary, category_id: catIds[a.cat],
      author_id: users[a.author], author_name: names[a.author], status, tags: a.tags, version: status === 'published' ? 1 + (a.views > 1000 ? 2 : 0) : 1,
      view_count: a.views, helpful_count: a.up, not_helpful_count: a.down, published_at: status === 'published' ? publishedAt : null,
      metadata: { seeded: true }, created_at: new Date(now - (a.age + 2) * DAY), updated_at: new Date(now - Math.max(0.2, a.age / 3) * DAY),
    });
    if (status === 'published') published++; else drafts++;
  }
  return `${CATEGORIES.length} categories, ${published} published + ${drafts} unpublished articles`;
}
