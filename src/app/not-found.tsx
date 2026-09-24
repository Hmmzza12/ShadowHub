import { Link } from '@tanstack/react-router'

export function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col gap-4 px-6 py-12">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <Link
        to="/"
        className="w-fit rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      >
        Return to the application shell
      </Link>
    </main>
  )
}
