import {
  resolvePremiumPricingForCountry,
  SUPPORTED_PRICING_COUNTRIES,
} from '../../src/utils/dailyAllowanceLogic.ts';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const queryCountry = (searchParams.get('country') || '').trim();
  const headerCountry = (
    request.headers.get('x-vercel-ip-country') ||
    request.headers.get('x-appengine-country') ||
    request.headers.get('cf-ipcountry') ||
    request.headers.get('x-country-code') ||
    ''
  )
    .trim()
    .toUpperCase();

  const effectiveCountry = (queryCountry || headerCountry || 'NG').trim().toUpperCase();
  const tier = resolvePremiumPricingForCountry(effectiveCountry);
  const stripeConfigured = Boolean((process.env.STRIPE_SECRET_KEY || '').trim());

  return Response.json(
    {
      detectedCountry: effectiveCountry,
      pricing: tier,
      supportedCountries: SUPPORTED_PRICING_COUNTRIES,
      paymentProvider: 'stripe',
      stripeConfigured,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
