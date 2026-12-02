import { Navigate } from 'react-router';

/** Older address of the advanced designer page. Its builder is a mode of the Workflows area, so this address opens that mode. */
const AdvancedWorkflows = () => <Navigate to="/workflows?tab=advanced&mode=designer" replace />;

export default AdvancedWorkflows;
