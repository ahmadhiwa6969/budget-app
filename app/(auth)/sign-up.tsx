import { AuthForm } from '../../src/features/AuthForm';
import { useSession } from '../../src/features/session';

export default function SignUpScreen() {
  const { signUp } = useSession();
  return (
    <AuthForm
      title="Create account"
      submitLabel="Create account"
      onSubmit={async (email, password) => {
        const { confirmEmail } = await signUp(email, password);
        if (confirmEmail) return 'Check your email to confirm your account, then sign in.';
      }}
      switchText="Already have an account? Sign in"
      switchHref="/sign-in"
    />
  );
}
