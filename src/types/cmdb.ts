
export interface ConfigurationItem {
  id: string;
  name: string;
  type: CIType;
  environment: Environment;
  lifecycleStatus: LifecycleStatus;
  owner: string;
  supportContacts: string[];
  azureResourceId?: string;
  attributes: Record<string, any>;
  createdAt: string;
  updatedAt: string;
  lastSyncAt?: string;
  tenantId: string;
}

export interface CIRelationship {
  id: string;
  sourceId: string;
  targetId: string;
  relationshipType: RelationshipType;
  createdAt: string;
  tenantId: string;
}

export interface CIAuditLog {
  id: string;
  ciId: string;
  action: AuditAction;
  changes: Record<string, { before: any; after: any }>;
  userId: string;
  timestamp: string;
  tenantId: string;
}

export interface AzureSyncJob {
  id: string;
  status: SyncStatus;
  startTime: string;
  endTime?: string;
  resourcesDiscovered: number;
  resourcesUpdated: number;
  errors: string[];
  tenantId: string;
}

export type CIType = 
  | 'virtual_machine'
  | 'storage_account'
  | 'database'
  | 'web_app'
  | 'function_app'
  | 'network'
  | 'load_balancer'
  | 'application'
  | 'service'
  | 'server'
  | 'custom';

export type Environment = 
  | 'production'
  | 'staging'
  | 'development'
  | 'testing'
  | 'qa';

export type LifecycleStatus = 
  | 'active'
  | 'inactive'
  | 'deprecated'
  | 'retired'
  | 'planned';

export type RelationshipType = 
  | 'depends_on'
  | 'hosted_on'
  | 'connects_to'
  | 'part_of'
  | 'manages'
  | 'monitors';

export type AuditAction = 
  | 'created'
  | 'updated'
  | 'deleted'
  | 'discovered'
  | 'sync_updated';

export type SyncStatus = 
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed';

export interface CMDBDashboardStats {
  totalCIs: number;
  cisByType: Record<CIType, number>;
  cisByEnvironment: Record<Environment, number>;
  cisByStatus: Record<LifecycleStatus, number>;
  lastSyncTime?: string;
  syncStatus: SyncStatus;
}
