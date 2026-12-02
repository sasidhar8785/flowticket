import React from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { CheckCircle, Clock } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router';

type SignupStatus = 'active' | 'pending_approval';

/** Shown after sign-up. The wording follows what the server answered, never a guess about e-mail. */
const OnboardingSuccess = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const status = (location.state as { status?: SignupStatus } | null)?.status;
  const pending = status === 'pending_approval';

  React.useEffect(() => {
    document.title = `${pending ? 'Request received' : 'Account created'} | FlowTicket`;
  }, [pending]);

  const title = pending ? 'Your request was received' : status === 'active' ? 'Account created' : 'Thanks for signing up';
  const text = pending
    ? 'An administrator needs to approve your account first. You can sign in once it is approved.'
    : status === 'active'
      ? 'Your account is ready. Sign in with the email address and password you chose.'
      : 'If you have already signed up, you can sign in now. If an administrator still has to approve your account, you can sign in once they do.';

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-12">
      <Card className="w-full max-w-md text-center">
        <CardHeader className="items-center space-y-4">
          {pending
            ? <Clock className="h-12 w-12 text-primary" aria-hidden="true" />
            : <CheckCircle className="h-12 w-12 text-green-600 dark:text-green-400" aria-hidden="true" />}
          <CardTitle className="text-2xl font-semibold" role="status">{title}</CardTitle>
          <CardDescription className="text-base">{text}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Button className="h-11" onClick={() => navigate('/login')}>
            Go to sign in
          </Button>
          <Button variant="ghost" className="h-11" onClick={() => navigate('/')}>
            Back to home
          </Button>
        </CardContent>
      </Card>
    </main>
  );
};

export default OnboardingSuccess;
