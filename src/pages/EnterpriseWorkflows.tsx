import { Navigate } from 'react-router';

/** Older address of the enterprise builder page. Its builder is a mode of the Workflows area, so this address opens that mode. */
const EnterpriseWorkflows = () => <Navigate to="/workflows?tab=visual&mode=studio" replace />;

export default EnterpriseWorkflows;
