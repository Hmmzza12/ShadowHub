import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

export function Shell() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col gap-8 px-6 py-12 sm:px-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">SHADOW HUB</h1>
        <p className="text-muted-foreground">Application shell</p>
      </header>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Foundation only</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm leading-6 text-muted-foreground">
            The desktop shell is ready. Library features are not enabled yet.
          </p>
        </CardContent>
      </Card>
    </main>
  )
}
