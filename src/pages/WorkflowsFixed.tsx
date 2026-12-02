import { Navigate } from 'react-router';

/** Older address of the page with the custom field tools and both builders. Its builder is a mode of the Workflows area, so this address opens that mode. */
const WorkflowsFixed = () => <Navigate to="/workflows?tab=custom-fields" replace />;

export default WorkflowsFixed;
