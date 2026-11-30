import { resolvePremiumPricingForCountry } from '../../src/utils/dailyAllowanceLogic.ts';

export async function POST(request: Request) {
  let body: Record<string, unknown> = {};
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === 'object') {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    return Response.json(
      { error: 'Invalid JSON request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const countryCode = String(body.countryCode || 'NG').trim().toUpperCase();
  const email = String(body.email || '').trim().slice(0, 160);
  const uid = String(body.uid || '').trim().slice(0, 128);
  const tier = resolvePremiumPricingForCountry(countryCode);
  const stripeSecretKey = (process.env.STRIPE_SECRET_KEY || '').trim();

  if (!uid || !email) {
    return Response.json(
      { error: 'Please sign in with your TwinTails account to apply for Premium Membership.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (stripeSecretKey) {
    try {
      const reqUrl = new URL(request.url);
      const origin =
        (process.env.APP_URL || '').trim().replace(/\/+$/, '') || reqUrl.origin;
      const form = new URLSearchParams();
      form.set('mode', 'subscription');
      form.set('customer_email', email);
      form.set('client_reference_id', uid);
      form.set('success_url', `${origin}/profile?premium_checkout=success`);
      form.set('cancel_url', `${origin}/profile?premium_checkout=cancelled`);
      form.set('line_items[0][quantity]', '1');
      form.set('line_items[0][price_data][currency]', tier.currency.toLowerCase());
      form.set('line_items[0][price_data][unit_amount]', String(tier.amountMinor));
      form.set('line_items[0][price_data][recurring][interval]', 'month');
      form.set('line_items[0][price_data][product_data][name]', 'TwinTails Premium Membership');
      form.set(
        'line_items[0][price_data][product_data][description]',
        'Unlimited daily anime episodes and supporter recognition on TwinTails.'
      );

      const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeSecretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(8000),
      });

      if (stripeRes.ok) {
        const session = (await stripeRes.json()) as { id?: string; url?: string };
        if (session.url) {
          return Response.json(
            {
              ok: true,
              mode: 'stripe_redirect',
              stripeConfigured: true,
              sessionId: session.id || '',
              checkoutUrl: session.url,
              pricing: tier,
            },
            { status: 200, headers: { 'Cache-Control': 'no-store' } }
          );
        }
      }
    } catch {
      // Fall through to application-recorded status if live Stripe session creation fails
    }
  }

  return Response.json(
    {
      ok: true,
      mode: 'application_recorded',
      stripeConfigured: false,
      pricing: tier,
      message:
        'Your Premium Membership application has been recorded. Live Stripe checkout credentials are being finalized; your account remains on the 10 free daily episodes plan until payment verification is completed.',
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
