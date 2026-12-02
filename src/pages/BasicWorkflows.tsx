import { Navigate } from 'react-router';

/** Older address of the basic builder page. Its builder is a mode of the Workflows area, so this address opens that mode. */
const BasicWorkflows = () => <Navigate to="/workflows?tab=basic&mode=steps" replace />;

export default BasicWorkflows;
