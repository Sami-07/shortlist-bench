export default function Home() {
  return (
    <>
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-6 py-24">
        <h1 className="text-4xl font-semibold tracking-tight">Shortlist Bench</h1>
        <p className="mt-4 text-lg leading-8 text-muted-foreground">
          A benchmark for searching an executive search firm&apos;s own candidate database, built on a fictional firm
          where the right answer to every search is known.
        </p>
      </main>
      <footer className="mx-auto w-full max-w-2xl space-y-1 border-t px-6 py-8 text-sm text-muted-foreground">
        <p>All people and companies are fictional.</p>
        <p>
          Built by{" "}
          <a href="https://abdulsami.dev" className="font-medium text-primary underline-offset-4 hover:underline">
            Abdul Sami
          </a>
          , previously lead founding engineer at Roger (YC S24).
        </p>
      </footer>
    </>
  );
}
