import React, { useEffect } from "react";
import { EnterpriseSettingsHub } from "@/components/settings/EnterpriseSettingsHub";

const Settings = () => {
  useEffect(() => {
    document.title = "Settings | FlowTicket";
  }, []);

  return (
    <div className="page-wide space-y-6 py-2">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
        <p className="text-muted-foreground">Manage your account and your organization.</p>
      </div>
      <EnterpriseSettingsHub />
    </div>
  );
};

export default Settings;
