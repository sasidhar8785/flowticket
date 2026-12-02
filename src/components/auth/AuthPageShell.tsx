import React from 'react';
import { Link } from 'react-router';
import { Card, CardContent } from '@/components/ui/card';

interface AuthPageShellProps {
  title: string;
  description?: string;
  children: React.ReactNode;
}

/** Centered single-column layout shared by the account recovery pages. */
export const AuthPageShell: React.FC<AuthPageShellProps> = ({ title, description, children }) => (
  <main className="min-h-screen bg-background flex flex-col items-center justify-center px-4 py-10">
    <div className="w-full max-w-md space-y-6">
      <Link to="/" className="flex items-center justify-center gap-2" aria-label="FlowTicket home">
        <div className="h-9 w-9 rounded-lg bg-primary flex items-center justify-center">
          <span className="text-primary-foreground font-bold text-sm">FT</span>
        </div>
        <span className="font-semibold text-lg text-foreground">FlowTicket</span>
      </Link>

      <div className="text-center space-y-2">
        <h1 className="text-2xl font-semibold text-foreground">{title}</h1>
        {description && <p className="text-muted-foreground">{description}</p>}
      </div>

      <Card className="shadow-sm">
        <CardContent className="p-6">{children}</CardContent>
      </Card>
    </div>
  </main>
);

export default AuthPageShell;
