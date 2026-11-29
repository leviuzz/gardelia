import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_OFFER_LIMITS,
  ASSISTANT_PACK_LIMITS,
  CARE_CONTRACT_ASSISTANT_FILTERS,
  assistantPackDeclineSchema,
  assistantPackRequestSchema,
  careContractListFiltersSchema,
  isAssistantPackRequestProblem,
  careAssistantMonthDue,
  careAssistantOfferColumns,
  careAssistantOfferOf,
  careAssistantOfferSchema,
  sameCareAssistantOffer,
  toFieldErrors,
  ASSISTANT_CREDITS,
  ASSISTANT_LIMITS,
  ASSISTANT_MODELS,
  assistantAnswerModel,
  assistantAnswerPrompt,
  assistantAnswerSystem,
  assistantCallCostMicros,
  assistantContractAvailable,
  assistantCreditGiveSchema,
  assistantDayStart,
  assistantDefaultKind,
  assistantEstimatedCostMicros,
  assistantQuestionSchema,
  assistantRecognitionPrompt,
  assistantRecognitionSystem,
  assistantShopAvailable,
  cleanAnswer,
  cleanRecognition,
  isAssistantModel,
  parsePlantCare,
} from '../src/index';

/** Floral Care, blocco 6 (ADR-085): le regole pure dell'Asistente de plantas. */
describe('Asistente de plantas: costo dai token veri', () => {
  const usage = {
    inputTokens: 1_000_000,
    outputTokens: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
  };

  it('listino per modello, in micro-USD (verificato sulla pagina dei prezzi)', () => {
    expect(assistantCallCostMicros('claude-opus-5-5', usage)).toBe(4_000_000);
    expect(assistantCallCostMicros('claude-sonnet-5-5', usage)).toBe(2_000_000);
    expect(assistantCallCostMicros('claude-haiku-5-5', { ...usage, inputTokens: 100_000 })).toBe(
      10_000,
    );
    // Uscita, scrittura e lettura della cache.
    expect(
      assistantCallCostMicros('claude-opus-5-5', {
        inputTokens: 1_000,
        outputTokens: 500,
        cacheCreationTokens: 2_000,
        cacheReadTokens: 10_000,
      }),
    ).toBe(4_000 + 10_000 + 10_000 + 2_000);
  });

  it('Haiku oltre i 100.000 token di richiesta (cache compresa) usa il secondo listino', () => {
    const cost = assistantCallCostMicros('claude-haiku-5-5', {
      inputTokens: 60_000,
      outputTokens: 1_000,
      cacheCreationTokens: 0,
      cacheReadTokens: 50_000,
    });
    expect(cost).toBe(30_000 + 2_500 + 2_500);
  });

  it('un modello del fallback si paga con il suo listino; uno sconosciuto come Opus 5', () => {
    expect(assistantCallCostMicros('claude-sonnet-5', usage)).toBe(2_000_000);
    expect(assistantCallCostMicros('claude-opus-4-8', usage)).toBe(5_000_000);
    expect(assistantCallCostMicros('claude-nuevo', usage)).toBe(5_000_000);
  });

  it('arrotonda per eccesso e stima una chiamata in modo prudente', () => {
    expect(
      assistantCallCostMicros('claude-haiku-5-5', {
        inputTokens: 1,
        outputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
      }),
    ).toBe(1);
    for (const model of ASSISTANT_MODELS) {
      expect(assistantEstimatedCostMicros(model)).toBeGreaterThan(0);
    }
    expect(assistantEstimatedCostMicros('claude-opus-5-5')).toBe(42_000);
    expect(isAssistantModel('claude-opus-5-5')).toBe(true);
    expect(isAssistantModel('gpt-4')).toBe(false);
  });

  it('il giorno dei limiti è quello della fioreria', () => {
    const start = assistantDayStart('America/Mexico_City', new Date('2026-11-25T05:30:00Z'));
    // Alle 23:30 del 24 a Città del Messico il giorno è ancora il 24.
    expect(start.toISOString()).toBe('2026-11-24T06:00:00.000Z');
  });
});

describe('Asistente de plantas: crediti della fioreria e mix dei modelli', () => {
  it('saldo della fioreria e del contratto, mai negativi', () => {
    expect(assistantShopAvailable(100, 30)).toBe(70);
    // I resi a fine contratto sono assegnazioni negative: tornano disponibili.
    expect(assistantShopAvailable(100, 30 - 10)).toBe(80);
    expect(assistantShopAvailable(10, 12)).toBe(0);
    expect(assistantContractAvailable(20, 5, 1)).toBe(14);
    expect(assistantContractAvailable(3, 3, 1)).toBe(0);
    expect(ASSISTANT_CREDITS.perAnswer).toBe(1);
  });

  it('«Dar créditos»: un intero da 1 al massimo', () => {
    expect(assistantCreditGiveSchema.parse({ credits: ' 20 ' })).toEqual({ credits: 20 });
    for (const credits of ['', '0', '2.5', 'abc', String(ASSISTANT_CREDITS.maxGive + 1)]) {
      expect(assistantCreditGiveSchema.safeParse({ credits }).success, credits).toBe(false);
    }
  });

  it('cura al modello leggero, problemi al principale; la scelta proposta dalla foto', () => {
    const models = { main: 'claude-opus-5-5', care: 'claude-haiku-5-5' } as const;
    expect(assistantAnswerModel(models, 'CARE')).toBe('claude-haiku-5-5');
    expect(assistantAnswerModel(models, 'PROBLEM')).toBe('claude-opus-5-5');
    expect(assistantDefaultKind({ looksUnhealthy: false, speciesKnown: true })).toBe('CARE');
    expect(assistantDefaultKind({ looksUnhealthy: true, speciesKnown: true })).toBe('PROBLEM');
    expect(assistantDefaultKind({ looksUnhealthy: false, speciesKnown: false })).toBe('PROBLEM');
  });
});

describe('Asistente de plantas: domanda e output del modello', () => {
  it('domanda ripulita, obbligatoria, al massimo 500 caratteri; specie vuota = «No sé»', () => {
    expect(
      assistantQuestionSchema.parse({
        kind: 'PROBLEM',
        question: '  ¿Por qué tiene hojas amarillas? ',
        speciesSlug: '',
      }),
    ).toEqual({ kind: 'PROBLEM', question: '¿Por qué tiene hojas amarillas?', speciesSlug: null });
    expect(assistantQuestionSchema.safeParse({ kind: 'CARE', question: '   ' }).success).toBe(
      false,
    );
    expect(
      assistantQuestionSchema.safeParse({
        kind: 'CARE',
        question: 'a'.repeat(ASSISTANT_LIMITS.question + 1),
      }).success,
    ).toBe(false);
    // Il tipo è obbligatorio: sceglie il modello.
    expect(assistantQuestionSchema.safeParse({ question: 'Hola' }).success).toBe(false);
    expect(
      assistantQuestionSchema.parse({ kind: 'CARE', question: 'Hola', speciesSlug: 'telefono' })
        .speciesSlug,
    ).toBe('telefono');
  });

  it('del riconoscimento restano solo specie della lista, senza doppioni, al massimo 3', () => {
    const allowed = new Set(['telefono', 'monstera', 'filodendro', 'calathea']);
    const clean = cleanRecognition(
      {
        photoUsable: true,
        candidates: [
          { slug: 'telefono', likelihood: 'high' },
          { slug: 'rosa', likelihood: 'medium' },
          { slug: 'telefono', likelihood: 'low' },
          { slug: ' filodendro ', likelihood: 'medium' },
          { slug: 'monstera', likelihood: 'low' },
          { slug: 'calathea', likelihood: 'low' },
        ],
        notInList: false,
        condition: `  Hojas   amarillas ${'x'.repeat(400)}`,
        looksUnhealthy: true,
      },
      allowed,
    );
    expect(clean.looksUnhealthy).toBe(true);
    // Una foto inutilizzabile non propone mai «Tiene un problema».
    expect(
      cleanRecognition(
        {
          photoUsable: false,
          candidates: [],
          notInList: false,
          condition: 'Muy oscura.',
          looksUnhealthy: true,
        },
        allowed,
      ).looksUnhealthy,
    ).toBe(false);
    expect(clean.candidates.map((candidate) => candidate.slug)).toEqual([
      'telefono',
      'filodendro',
      'monstera',
    ]);
    expect(clean.condition.startsWith('Hojas amarillas')).toBe(true);
    expect(clean.condition.length).toBeLessThanOrEqual(ASSISTANT_LIMITS.conditionChars);
  });

  it('della risposta al massimo 5 passi non vuoti; se non è sicura consiglia la fioreria', () => {
    const clean = cleanAnswer({
      answer: 'Riega menos.',
      steps: ['Uno', '  ', 'Dos', 'Tres', 'Cuatro', 'Cinco', 'Seis'],
      unsure: true,
      askFlorist: false,
    });
    expect(clean.steps).toEqual(['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco']);
    expect(clean.askFlorist).toBe(true);
  });
});

describe('Asistente de plantas: prompt', () => {
  const species = [
    { slug: 'telefono', name: 'Teléfono', scientificName: 'Epipremnum aureum' },
    { slug: 'calathea', name: 'Calathea', scientificName: 'Goeppertia spp.' },
  ];

  it('il sistema del riconoscimento è stabile (cache) e contiene la lista e le regole', () => {
    const system = assistantRecognitionSystem(species);
    expect(system).toBe(assistantRecognitionSystem([...species].reverse()));
    expect(system).toContain('calathea | Calathea | Goeppertia spp.');
    expect(system).toContain('telefono | Teléfono | Epipremnum aureum');
    expect(system).toContain('only slugs from the LIST');
    expect(system).toContain('looksUnhealthy');
    expect(assistantRecognitionPrompt({ locale: 'it-IT', recordSlug: 'telefono' })).toContain(
      'Italian',
    );
    expect(assistantRecognitionPrompt({ locale: 'es-MX', recordSlug: null })).not.toContain(
      'record',
    );
  });

  it('le regole della risposta vietano dosi e frasi sulla tossicità (prompt v2)', () => {
    const system = assistantAnswerSystem();
    expect(system).toContain('Never give doses');
    expect(system).toContain('Do not talk about toxicity');
    expect(system).toContain('Never give fixed schedules');
    // Dopo la prova: il cliente come pubblico, il «tú», risposte brevi, piante in terra.
    expect(system).toContain("florist's customer");
    expect(system).toContain('"tú"');
    expect(system).toContain('at most about 70 words');
    expect(system).toContain('in the ground');
  });

  it('la domanda porta specie, dati di cura, scheda, foto e risposte precedenti', () => {
    const care = parsePlantCare({
      light: 'LOW',
      watering: 'DRY_BETWEEN',
      humidity: 'MEDIUM',
      petToxicity: 'TOXIC',
      toxicitySource: 'ASPCA',
      reviewed: false,
    });
    const prompt = assistantAnswerPrompt({
      locale: 'es-MX',
      kind: 'CARE',
      species: { ...species[0]!, care },
      plant: {
        size: 'MEDIUM',
        location: 'Recepción',
        light: 'LOW',
        watering: null,
        instructions: 'No mover',
      },
      condition: 'Hojas amarillas en la base.',
      previous: [{ question: '¿Riego?', answer: 'Menos.' }],
      question: '¿Y la luz?',
    });
    expect(prompt).toContain('Spanish as spoken in Mexico');
    expect(prompt).toContain('The person wants: to know how to care for the plant');
    expect(prompt).toContain('Teléfono (Epipremnum aureum)');
    // Luce bassa: tollera poca luce ma cresce meglio con luce indiretta (mai «lontano dalle finestre»).
    expect(prompt).toContain('tolerates low light, but grows best in bright indirect light');
    expect(prompt).not.toContain('away from windows');
    expect(prompt).toContain('location: Recepción');
    expect(prompt).toContain('Hojas amarillas en la base.');
    expect(prompt).toContain('Earlier question 1: ¿Riego?');
    expect(prompt.endsWith('Question: ¿Y la luz?')).toBe(true);
    expect(prompt).not.toContain('TOXIC');
    expect(
      assistantAnswerPrompt({
        locale: 'en-US',
        species: null,
        plant: null,
        condition: '',
        previous: [],
        question: 'Help',
      }),
    ).toContain('Species: unknown');
    // Senza il tipo (le domande della prova pagata) la riga non c'è.
    expect(
      assistantAnswerPrompt({
        locale: 'en-US',
        species: null,
        plant: null,
        condition: '',
        previous: [],
        question: 'Help',
      }),
    ).not.toContain('The person wants');
  });
});

describe('dati di cura delle piante', () => {
  it('valori validi passano, il resto diventa null senza eccezioni', () => {
    expect(
      parsePlantCare({
        light: 'HIGH',
        watering: 'LITTLE',
        humidity: 'LOW',
        petToxicity: 'VARIES',
        toxicitySource: null,
        reviewed: false,
      }),
    ).not.toBeNull();
    expect(parsePlantCare(null)).toBeNull();
    expect(parsePlantCare({ light: 'HIGH' })).toBeNull();
    expect(
      parsePlantCare({
        light: 'HIGH',
        watering: 'LITTLE',
        humidity: 'LOW',
        petToxicity: 'TOXIC',
        toxicitySource: 'ASPCA',
        reviewed: false,
        extra: 1,
      }),
    ).toBeNull();
  });
});

describe("l'offerta dell'assistente ai clienti (M6-3)", () => {
  const schema = careAssistantOfferSchema('MXN');
  const fieldErrors = (input: Record<string, unknown>) => {
    const result = schema.safeParse(input);
    return result.success ? {} : toFieldErrors(result.error);
  };

  it('spenta non salva niente, anche con i campi pieni', () => {
    expect(schema.parse({ monthlyCredits: '20', monthlyFee: '99', packCredits: '100' })).toBeNull();
  });

  it('accesa vuole le domande al mese; il canone vuoto vale 0', () => {
    expect(fieldErrors({ offered: 'on' })).toEqual({ monthlyCredits: 'required' });
    expect(schema.parse({ offered: 'on', monthlyCredits: '20', monthlyFee: '' })).toEqual({
      monthlyCredits: 20,
      monthlyFeeMinor: 0,
      pack: null,
    });
    expect(
      fieldErrors({
        offered: 'on',
        monthlyCredits: String(ASSISTANT_OFFER_LIMITS.monthlyCredits + 1),
      }),
    ).toEqual({ monthlyCredits: 'out_of_range' });
  });

  it('il pacchetto si scrive tutto, con un prezzo sopra 0', () => {
    expect(fieldErrors({ offered: 'on', monthlyCredits: '20', packCredits: '100' })).toEqual({
      packPrice: 'required',
    });
    expect(fieldErrors({ offered: 'on', monthlyCredits: '20', packPrice: '299' })).toEqual({
      packCredits: 'required',
    });
    expect(
      fieldErrors({ offered: 'on', monthlyCredits: '20', packCredits: '100', packPrice: '0' }),
    ).toEqual({ packPrice: 'assistant_pack_price' });
    expect(
      schema.parse({
        offered: 'on',
        monthlyCredits: '20',
        monthlyFee: '99',
        packCredits: '100',
        packPrice: '299',
      }),
    ).toEqual({
      monthlyCredits: 20,
      monthlyFeeMinor: 9_900,
      pack: { credits: 100, priceMinor: 29_900 },
    });
  });

  it('colonne e offerta vanno e tornano; 0 domande = nessuna offerta', () => {
    const offer = {
      monthlyCredits: 20,
      monthlyFeeMinor: 9_900,
      pack: { credits: 100, priceMinor: 29_900 },
    };
    expect(careAssistantOfferOf(careAssistantOfferColumns(offer))).toEqual(offer);
    expect(careAssistantOfferColumns(null)).toEqual({
      assistantMonthlyCredits: 0,
      assistantMonthlyFeeMinor: 0,
      assistantPackCredits: null,
      assistantPackPriceMinor: null,
    });
    expect(careAssistantOfferOf(careAssistantOfferColumns(null))).toBeNull();
    expect(sameCareAssistantOffer(offer, { ...offer })).toBe(true);
    expect(sameCareAssistantOffer(offer, { ...offer, monthlyFeeMinor: 0 })).toBe(false);
    expect(sameCareAssistantOffer(offer, { ...offer, pack: null })).toBe(false);
    expect(sameCareAssistantOffer(null, null)).toBe(true);
    expect(sameCareAssistantOffer(offer, null)).toBe(false);
  });

  it('le domande del mese solo nei mesi in cui il contratto è in corso (revisione di M6)', () => {
    const d = (year: number, month: number, day: number) => ({ year, month, day });
    const nov = d(2026, 11, 1);
    const dec = d(2026, 12, 1);
    // Parte a metà mese: il mese conta intero; parte il mese dopo: questo no.
    expect(careAssistantMonthDue({ startDate: d(2026, 11, 20), endDate: null }, nov)).toBe(true);
    expect(careAssistantMonthDue({ startDate: d(2026, 12, 15), endDate: null }, nov)).toBe(false);
    expect(careAssistantMonthDue({ startDate: d(2026, 12, 15), endDate: null }, dec)).toBe(true);
    // Finito il 30 novembre: dicembre no (anche se il lavoro lo chiude il 1° dicembre).
    const ended = { startDate: d(2026, 1, 10), endDate: d(2026, 11, 30) };
    expect(careAssistantMonthDue(ended, nov)).toBe(true);
    expect(careAssistantMonthDue(ended, dec)).toBe(false);
    // L'ultimo giorno è il 1° dicembre: dicembre conta intero (niente frazioni).
    expect(careAssistantMonthDue({ ...ended, endDate: d(2026, 12, 1) }, dec)).toBe(true);
    // Il periodo può arrivare con un giorno qualunque: conta il suo mese.
    expect(
      careAssistantMonthDue({ startDate: d(2026, 12, 15), endDate: null }, d(2026, 12, 9)),
    ).toBe(true);
  });
});

describe('i pacchetti chiesti dal cliente (M6-3b)', () => {
  it('la richiesta porta solo la chiave d’invio: domande e prezzo li legge il database', () => {
    const key = '0b6f3c56-2c1e-4c55-9a3e-0a3f6f1d2c11';
    expect(assistantPackRequestSchema.parse({ submitKey: ` ${key} ` })).toEqual({ submitKey: key });
    // Il browser non può mandare quantità o prezzo: lo schema li ignora.
    expect(
      assistantPackRequestSchema.parse({ submitKey: key, credits: '999', priceMinor: '1' }),
    ).toEqual({ submitKey: key });
    const missing = assistantPackRequestSchema.safeParse({});
    expect(missing.success).toBe(false);
    if (!missing.success) expect(toFieldErrors(missing.error)).toEqual({ submitKey: 'required' });
  });

  it('il rifiuto ha un motivo facoltativo, al massimo 300 caratteri', () => {
    expect(assistantPackDeclineSchema.parse({ reason: '  ' })).toEqual({ reason: null });
    expect(assistantPackDeclineSchema.parse({})).toEqual({ reason: null });
    expect(assistantPackDeclineSchema.parse({ reason: ' Ya tienes muchas ' })).toEqual({
      reason: 'Ya tienes muchas',
    });
    const long = assistantPackDeclineSchema.safeParse({
      reason: 'x'.repeat(ASSISTANT_PACK_LIMITS.declineReason + 1),
    });
    expect(long.success).toBe(false);
    if (!long.success) expect(toFieldErrors(long.error)).toEqual({ reason: 'too_long' });
  });

  it('i codici del database che non creano la richiesta', () => {
    expect(isAssistantPackRequestProblem('assistant_pack_pending')).toBe(true);
    expect(isAssistantPackRequestProblem('assistant_pack_unavailable')).toBe(true);
    expect(isAssistantPackRequestProblem('assistant_contract_closed')).toBe(true);
    // Un id (la richiesta creata) o altro testo non sono codici.
    expect(isAssistantPackRequestProblem('0b6f3c56-2c1e-4c55-9a3e-0a3f6f1d2c11')).toBe(false);
    expect(isAssistantPackRequestProblem(null)).toBe(false);
  });

  it("il filtro «Domande da approvare» dell'elenco dei contratti", () => {
    expect(CARE_CONTRACT_ASSISTANT_FILTERS).toEqual(['requested']);
    expect(careContractListFiltersSchema.parse({ assistant: 'requested' }).assistant).toBe(
      'requested',
    );
    expect(careContractListFiltersSchema.parse({ assistant: 'other' }).assistant).toBeNull();
    expect(careContractListFiltersSchema.parse({}).assistant).toBeNull();
  });
});
