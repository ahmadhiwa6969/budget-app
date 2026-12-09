import { AuthForm } from '../../src/features/AuthForm';
import { useSession } from '../../src/features/session';

export default function SignInScreen() {
  const { signIn } = useSession();
  return (
    <AuthForm
      title="Sign in"
      submitLabel="Sign in"
      onSubmit={(email, password) => signIn(email, password)}
      switchText="New here? Create an account"
      switchHref="/sign-up"
    />
  );
}
