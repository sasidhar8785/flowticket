export interface Notification {
  id: string;
  title: string;
  message: string;
  notification_type: string;
  priority: number;
  action_url?: string;
  action_text?: string;
  is_read: boolean;
  is_dismissed: boolean;
  read_at?: string;
  created_at: string;
  source_entity_type?: string;
  source_entity_id?: string;
}

export interface NotificationResponse {
  notifications: Notification[];
  pagination: {
    limit: number;
    offset: number;
    total: number;
  };
  unread_count: number;
}

export interface CreateNotificationRequest {
  tenantId: string;
  userId: string;
  title: string;
  message: string;
  notificationType: string;
  priority?: number;
  actionUrl?: string;
  actionText?: string;
  sourceEntityType?: string;
  sourceEntityId?: string;
  channels?: string[];
}

export interface NotificationTemplate {
  id: string;
  template_name: string;
  template_type: string;
  channel: string;
  subject_template: string;
  body_template: string;
  html_template?: string;
  variables: string[];
  is_system_template: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface NotificationRule {
  id: string;
  rule_name: string;
  trigger_event: string;
  conditions: any;
  template_id: string;
  channels: string[];
  recipients: any;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  template_name?: string;
  template_type?: string;
  created_by_name?: string;
}
