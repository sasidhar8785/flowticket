
import { User, Tenant, Ticket, Comment, DashboardStats, SLAOption } from "@/types";

// Mock Users
export const users: User[] = [
  {
    id: "user-1",
    name: "John Doe",
    email: "john@acme.com",
    role: "admin",
    tenantId: "tenant-1",
    avatar: "https://i.pravatar.cc/150?img=1",
  },
  {
    id: "user-2",
    name: "Jane Smith",
    email: "jane@acme.com",
    role: "agent",
    tenantId: "tenant-1",
    avatar: "https://i.pravatar.cc/150?img=2",
  },
  {
    id: "user-3",
    name: "Bob Johnson",
    email: "bob@acme.com",
    role: "customer",
    tenantId: "tenant-1",
    avatar: "https://i.pravatar.cc/150?img=3",
  },
  {
    id: "user-4",
    name: "Alice Williams",
    email: "alice@xyz.com",
    role: "admin",
    tenantId: "tenant-2",
    avatar: "https://i.pravatar.cc/150?img=4",
  },
  {
    id: "user-5",
    name: "Michael Brown",
    email: "michael@globex.com",
    role: "admin",
    tenantId: "tenant-3",
    avatar: "https://i.pravatar.cc/150?img=5",
  },
  {
    id: "user-6",
    name: "Sarah Garcia",
    email: "sarah@globex.com",
    role: "agent",
    tenantId: "tenant-3",
    avatar: "https://i.pravatar.cc/150?img=6",
  },
];

// Mock Tenants
export const tenants: Tenant[] = [
  {
    id: "tenant-1",
    name: "Acme Corporation",
    domain: "acme.com",
    logo: "/logos/acme-logo.svg",
    userRole: "global_admin",
    settings: {
      primaryColor: "#2563eb",
      supportEmail: "support@acme.com",
      ticketCategories: ["Technical", "Billing", "General", "Feature Request"],
      priorities: ["Low", "Medium", "High", "Critical"],
      slaOptions: [
        {
          id: "sla-1",
          name: "Standard",
          responseTime: 24,
          resolutionTime: 72
        },
        {
          id: "sla-2",
          name: "Premium",
          responseTime: 4,
          resolutionTime: 24
        },
        {
          id: "sla-3",
          name: "Emergency",
          responseTime: 1,
          resolutionTime: 8
        }
      ],
      users: users.filter(user => user.tenantId === "tenant-1") // Add users to tenant settings
    },
  },
  {
    id: "tenant-2",
    name: "XYZ Industries",
    domain: "xyz.com",
    logo: "/logos/xyz-logo.svg",
    userRole: "tenant_admin",
    settings: {
      primaryColor: "#0891b2",
      supportEmail: "help@xyz.com",
      ticketCategories: ["Technical", "Account", "Billing", "Other"],
      priorities: ["Normal", "Urgent", "Critical"],
      slaOptions: [
        {
          id: "sla-1",
          name: "Basic",
          responseTime: 48,
          resolutionTime: 96
        },
        {
          id: "sla-2",
          name: "Urgent",
          responseTime: 8,
          resolutionTime: 48
        }
      ],
      users: users.filter(user => user.tenantId === "tenant-2") // Add users to tenant settings
    },
  },
  {
    id: "tenant-3",
    name: "Globex Corporation",
    domain: "globex.com",
    logo: "/logos/globex-logo.svg",
    userRole: "tenant_admin",
    settings: {
      primaryColor: "#7c3aed",
      supportEmail: "support@globex.com",
      ticketCategories: ["Bug", "Feature", "Question", "Enhancement"],
      priorities: ["Low", "Medium", "High", "Blocker"],
      slaOptions: [
        {
          id: "sla-1",
          name: "Free Tier",
          responseTime: 72,
          resolutionTime: 120
        },
        {
          id: "sla-2",
          name: "Business",
          responseTime: 12,
          resolutionTime: 48
        },
        {
          id: "sla-3",
          name: "Enterprise",
          responseTime: 4,
          resolutionTime: 24
        }
      ],
      users: users.filter(user => user.tenantId === "tenant-3") // Add users to tenant settings
    },
  },
];

// Mock Tickets
export const tickets: Ticket[] = [
  {
    id: "ticket-1",
    title: "Cannot access dashboard",
    description: "I'm getting an error when trying to access the dashboard",
    status: "open",
    priority: "High",
    category: "Technical",
    createdAt: "2025-05-10T10:30:00Z",
    updatedAt: "2025-05-10T10:30:00Z",
    createdBy: "user-3",
    assignedTo: "user-2",
    tenantId: "tenant-1",
    dueDate: "2025-05-12T10:30:00Z",
    slaId: "sla-2"
  },
  {
    id: "ticket-2",
    title: "Billing discrepancy",
    description: "My latest invoice shows charges for services I didn't use",
    status: "in_progress",
    priority: "Medium",
    category: "Billing",
    createdAt: "2025-05-09T14:20:00Z",
    updatedAt: "2025-05-10T09:15:00Z",
    createdBy: "user-3",
    assignedTo: "user-1",
    tenantId: "tenant-1",
    dueDate: "2025-05-13T14:20:00Z",
    slaId: "sla-1"
  },
  {
    id: "ticket-3",
    title: "Feature request: Export reports",
    description: "Would like to be able to export reports to CSV",
    status: "open",
    priority: "Low",
    category: "Feature Request",
    createdAt: "2025-05-08T11:45:00Z",
    updatedAt: "2025-05-08T11:45:00Z",
    createdBy: "user-3",
    tenantId: "tenant-1",
    dueDate: "2025-05-15T11:45:00Z",
    slaId: "sla-1"
  },
  {
    id: "ticket-4",
    title: "Login issues",
    description: "Unable to login with correct credentials",
    status: "resolved",
    priority: "Critical",
    category: "Technical",
    createdAt: "2025-05-07T08:30:00Z",
    updatedAt: "2025-05-07T16:45:00Z",
    createdBy: "user-3",
    assignedTo: "user-2",
    tenantId: "tenant-1",
    dueDate: "2025-05-08T08:30:00Z",
    slaId: "sla-3"
  },
  {
    id: "ticket-5",
    title: "Account upgrade request",
    description: "I'd like to upgrade my account to the premium plan",
    status: "closed",
    priority: "Normal",
    category: "Account",
    createdAt: "2025-05-05T13:15:00Z",
    updatedAt: "2025-05-06T10:30:00Z",
    createdBy: "user-4",
    assignedTo: "user-4",
    tenantId: "tenant-2",
    dueDate: "2025-05-08T13:15:00Z",
    slaId: "sla-2"
  },
];

// Mock Comments
export const comments: Comment[] = [
  {
    id: "comment-1",
    content: "I've tried clearing my cache but still having the same issue",
    createdAt: "2025-05-10T11:15:00Z",
    createdBy: "user-3",
    ticketId: "ticket-1",
  },
  {
    id: "comment-2",
    content: "Can you please tell me which browser and version you're using?",
    createdAt: "2025-05-10T13:30:00Z",
    createdBy: "user-2",
    ticketId: "ticket-1",
  },
  {
    id: "comment-3",
    content: "I'm looking into this issue now and will get back to you shortly",
    createdAt: "2025-05-10T09:45:00Z",
    createdBy: "user-1",
    ticketId: "ticket-2",
  },
  {
    id: "comment-4",
    content: "The issue has been resolved. A server restart fixed the problem.",
    createdAt: "2025-05-07T16:30:00Z",
    createdBy: "user-2",
    ticketId: "ticket-4",
  },
];

// Mock Dashboard Stats
export const dashboardStats: {[key: string]: DashboardStats} = {
  "tenant-1": {
    totalTickets: 4,
    openTickets: 2,
    resolvedTickets: 1,
    avgResolutionTime: "8h 15m",
  },
  "tenant-2": {
    totalTickets: 1,
    openTickets: 0,
    resolvedTickets: 0,
    avgResolutionTime: "0h 0m",
  },
  "tenant-3": {
    totalTickets: 3,
    openTickets: 1,
    resolvedTickets: 2,
    avgResolutionTime: "10h 45m",
  },
};

// Current logged in user (as a global admin)
export const currentUser = {
  ...users[0],
  role: "admin" // Ensuring the mock user is an admin
};
