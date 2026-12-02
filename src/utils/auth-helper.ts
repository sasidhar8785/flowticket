// Utility to get current auth token for file uploads
export const ensureAuthToken = () => {
  // Use the same token key as api-client and other services
  const currentToken = localStorage.getItem('flowticket_auth_token');
  
  if (currentToken) {
    console.log('✅ Using current auth token for file upload');
    return currentToken;
  }
  
  console.warn('⚠️ No auth token found in localStorage');
  return null;
};
