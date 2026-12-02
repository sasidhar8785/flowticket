/**
 * FeatureGate Component
 * 
 * Declarative component for feature-based access control in the UI.
 * Wraps content and shows/hides based on feature availability.
 */

import React, { ReactNode } from 'react';
import { useFeatureGate, useAnyFeature, useAllFeatures, FEATURES, PLANS, FEATURE_METADATA } from '@/hooks/useFeatureGate';
import type { FeatureName, PlanId } from '@/hooks/useFeatureGate';
import { Link } from 'react-router';
import { Lock, Crown, Zap, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';

// ============================================================================
// TYPES
// ============================================================================

interface FeatureGateProps {
  /** Single feature to check */
  feature?: FeatureName;
  /** Multiple features - user needs ANY of these */
  anyOf?: FeatureName[];
  /** Multiple features - user needs ALL of these */
  allOf?: FeatureName[];
  /** Content to show when feature is available */
  children: ReactNode;
  /** Content to show when feature is not available (optional) */
  fallback?: ReactNode;
  /** Show upgrade prompt instead of hiding content */
  showUpgradePrompt?: boolean;
  /** Custom upgrade message */
  upgradeMessage?: string;
  /** Hide completely when not available (default: show fallback or upgrade prompt) */
  hideWhenLocked?: boolean;
}

interface UpgradePromptProps {
  feature: FeatureName;
  currentPlan: PlanId | null;
  minimumPlan: PlanId;
  message?: string;
  variant?: 'card' | 'inline' | 'banner';
}

// ============================================================================
// UPGRADE PROMPT COMPONENT
// ============================================================================

function UpgradePrompt({ 
  feature, 
  currentPlan, 
  minimumPlan, 
  message,
  variant = 'card' 
}: UpgradePromptProps) {
  const metadata = FEATURE_METADATA[feature];
  const planInfo = PLANS[minimumPlan];
  
  const getPlanIcon = (plan: PlanId) => {
    switch (plan) {
      case 'enterprise': return <Crown className="h-5 w-5 text-amber-500" />;
      case 'professional': return <Zap className="h-5 w-5 text-blue-500" />;
      case 'basic': return <Sparkles className="h-5 w-5 text-green-500" />;
      default: return <Lock className="h-5 w-5 text-gray-500" />;
    }
  };

  const getPlanBadgeVariant = (plan: PlanId): "default" | "secondary" | "destructive" | "outline" => {
    switch (plan) {
      case 'enterprise': return 'default';
      case 'professional': return 'secondary';
      default: return 'outline';
    }
  };

  if (variant === 'inline') {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Lock className="h-4 w-4" />
        <span>
          {message || `${metadata?.name || feature} requires ${planInfo?.name || minimumPlan} plan`}
        </span>
        <Link to="/settings/plan">
          <Button variant="link" size="sm" className="p-0 h-auto">
            Upgrade
          </Button>
        </Link>
      </div>
    );
  }

  if (variant === 'banner') {
    return (
      <Alert className="border-amber-200 bg-amber-50 dark:bg-amber-950/20">
        <Lock className="h-4 w-4 text-amber-600" />
        <AlertTitle className="text-amber-800 dark:text-amber-200">
          Feature locked
        </AlertTitle>
        <AlertDescription className="text-amber-700 dark:text-amber-300">
          {message || `${metadata?.name || feature} is available on ${planInfo?.name || minimumPlan} plan and above.`}
          {' '}
          <Link to="/settings/plan" className="underline font-medium">
            View plans
          </Link>
        </AlertDescription>
      </Alert>
    );
  }

  // Card variant (default)
  return (
    <Card className="border-dashed border-2 border-muted">
      <CardHeader className="text-center pb-2">
        <div className="mx-auto mb-2 rounded-full bg-muted p-3 w-fit">
          {getPlanIcon(minimumPlan)}
        </div>
        <CardTitle className="text-lg">
          {metadata?.name || feature}
        </CardTitle>
        <CardDescription>
          {message || metadata?.description || `This feature requires an upgrade`}
        </CardDescription>
      </CardHeader>
      <CardContent className="text-center space-y-4">
        <div className="flex items-center justify-center gap-2">
          <span className="text-sm text-muted-foreground">Required plan:</span>
          <Badge variant={getPlanBadgeVariant(minimumPlan)}>
            {planInfo?.name || minimumPlan}
          </Badge>
        </div>
        {currentPlan && (
          <p className="text-xs text-muted-foreground">
            Your current plan: <span className="font-medium">{PLANS[currentPlan]?.name || currentPlan}</span>
          </p>
        )}
        <Link to="/settings/plan">
          <Button className="w-full">
            <Crown className="mr-2 h-4 w-4" />
            See plans
          </Button>
        </Link>
      </CardContent>
    </Card>
  );
}

// ============================================================================
// FEATURE GATE COMPONENT
// ============================================================================

/**
 * FeatureGate - Conditionally render content based on feature availability
 * 
 * @example
 * // Single feature check
 * <FeatureGate feature={FEATURES.WORKFLOW_AUTOMATION}>
 *   <WorkflowBuilder />
 * </FeatureGate>
 * 
 * @example
 * // Any of multiple features
 * <FeatureGate anyOf={[FEATURES.BASIC_REPORTING, FEATURES.ADVANCED_REPORTING]}>
 *   <ReportsDashboard />
 * </FeatureGate>
 * 
 * @example
 * // Show upgrade prompt
 * <FeatureGate feature={FEATURES.SSO} showUpgradePrompt>
 *   <SSOSettings />
 * </FeatureGate>
 */
export function FeatureGate({
  feature,
  anyOf,
  allOf,
  children,
  fallback,
  showUpgradePrompt = false,
  upgradeMessage,
  hideWhenLocked = false
}: FeatureGateProps) {
  // Determine which hook to use based on props
  const singleFeature = useFeatureGate(feature || FEATURES.TICKET_MANAGEMENT);
  const anyFeatures = useAnyFeature(anyOf || []);
  const allFeatures = useAllFeatures(allOf || []);

  // Select the appropriate result
  let result;
  let featureToShow: FeatureName;
  
  if (feature) {
    result = singleFeature;
    featureToShow = feature;
  } else if (anyOf && anyOf.length > 0) {
    result = anyFeatures;
    featureToShow = anyOf[0];
  } else if (allOf && allOf.length > 0) {
    result = allFeatures;
    featureToShow = allOf[0];
  } else {
    // No feature specified, show children
    return <>{children}</>;
  }

  const { hasAccess, loading, currentPlan, minimumPlan } = result;

  // While loading, show nothing or a skeleton
  if (loading) {
    return null;
  }

  // If user has access, show children
  if (hasAccess) {
    return <>{children}</>;
  }

  // If hideWhenLocked, don't show anything
  if (hideWhenLocked) {
    return null;
  }

  // If fallback is provided, show it
  if (fallback) {
    return <>{fallback}</>;
  }

  // If showUpgradePrompt, show the upgrade prompt
  if (showUpgradePrompt && minimumPlan) {
    return (
      <UpgradePrompt
        feature={featureToShow}
        currentPlan={currentPlan}
        minimumPlan={minimumPlan}
        message={upgradeMessage}
      />
    );
  }

  // Default: show nothing
  return null;
}

// ============================================================================
// FEATURE BADGE COMPONENT
// ============================================================================

interface FeatureBadgeProps {
  feature: FeatureName;
  showLockIcon?: boolean;
}

/**
 * FeatureBadge - Shows a badge indicating feature availability
 */
export function FeatureBadge({ feature, showLockIcon = true }: FeatureBadgeProps) {
  const { hasAccess, minimumPlan } = useFeatureGate(feature);
  const metadata = FEATURE_METADATA[feature];
  
  if (hasAccess) {
    return (
      <Badge variant="secondary" className="text-xs">
        {metadata?.name || feature}
      </Badge>
    );
  }

  return (
    <Badge variant="outline" className="text-xs text-muted-foreground">
      {showLockIcon && <Lock className="h-3 w-3 mr-1" />}
      {PLANS[minimumPlan || 'enterprise']?.name}
    </Badge>
  );
}

// ============================================================================
// FEATURE BUTTON COMPONENT
// ============================================================================

interface FeatureButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  feature: FeatureName;
  children: ReactNode;
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "lg" | "icon";
  showLockWhenDisabled?: boolean;
}

/**
 * FeatureButton - A button that is disabled when feature is not available
 */
export function FeatureButton({
  feature,
  children,
  variant = "default",
  size = "default",
  showLockWhenDisabled = true,
  ...props
}: FeatureButtonProps) {
  const { hasAccess, minimumPlan } = useFeatureGate(feature);
  
  if (hasAccess) {
    return (
      <Button variant={variant} size={size} {...props}>
        {children}
      </Button>
    );
  }

  return (
    <Button
      variant="outline"
      size={size}
      disabled
      title={`Requires ${PLANS[minimumPlan || 'enterprise']?.name} plan`}
      {...props}
    >
      {showLockWhenDisabled && <Lock className="h-4 w-4 mr-2" />}
      {children}
    </Button>
  );
}

// ============================================================================
// EXPORTS
// ============================================================================

export { UpgradePrompt };
export { FEATURES, PLANS, FEATURE_METADATA };
export type { FeatureName, PlanId };
