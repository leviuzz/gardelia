import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

/** Un numero principale dei Report: icona, etichetta, valore e una riga di aiuto. */
export function ReportKpi({
  icon,
  label,
  value,
  hint,
  testId,
}: {
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly value: string;
  readonly hint?: string;
  readonly testId?: string;
}) {
  return (
    <Card data-testid={testId}>
      <CardContent className="space-y-1 pt-6">
        <p className="flex items-center gap-2 text-sm text-muted-foreground [&>svg]:size-4">
          {icon}
          {label}
        </p>
        <p className="font-display text-2xl font-semibold tabular-nums">{value}</p>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </CardContent>
    </Card>
  );
}

/**
 * «Scarica CSV» di una tabella dei Report (ADR-103): il file lo prepara il server (solo chi
 * gestisce), si scarica e non si apre come pagina. Come ogni pulsante, non esce sul foglio.
 */
export function ReportCsvLink({
  href,
  label,
  testId,
}: {
  readonly href: string;
  readonly label: string;
  readonly testId?: string;
}) {
  return (
    <Button asChild variant="outline" size="sm">
      <a href={href} download data-testid={testId}>
        <Download aria-hidden="true" />
        {label}
      </a>
    </Button>
  );
}
