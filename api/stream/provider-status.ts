export function GET() {
  return Response.json({
    licensedStreamProviderConfigured: Boolean(process.env.LICENSED_STREAM_PROVIDER_URL),
  });
}
