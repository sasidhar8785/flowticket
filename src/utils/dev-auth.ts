// Development helper: clear the stored session.
//
// This module used to auto-store a fake "mock-token" and a hard-coded demo tenant in localStorage in dev
// builds. The backend verifies real signed JWTs (and the app no longer fabricates a user from a stored
// token), so a fake token only produced 401s and a half-logged-in UI. Sign in through the login form.

export const clearDevelopmentAuth = () => {
  localStorage.removeItem('flowticket_auth_token');
  localStorage.removeItem('flowticket_refresh_token');
  localStorage.removeItem('currentTenantId');
  window.location.reload();
};

if (import.meta.env.DEV) {
  (window as any).clearDevAuth = clearDevelopmentAuth;
}
