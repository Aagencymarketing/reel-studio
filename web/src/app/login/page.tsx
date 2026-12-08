import { LoginForm } from "./login-form";

export default function LoginPage() {
  return (
    <main className="flex flex-1 items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight">Reel Studio</h1>
        <p className="mt-1 text-sm text-zinc-500">Accesso riservato al team dell&apos;agenzia.</p>
        <LoginForm />
      </div>
    </main>
  );
}
