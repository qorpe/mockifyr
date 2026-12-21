namespace Mockifyr.Core;

/// <summary>What a presented sandbox credential turned out to be.</summary>
public enum SandboxCredentialStatus
{
    /// <summary>
    /// It resolved to a sandbox key, either the key itself or a valid access token issued to it. The
    /// key's own lifecycle (expiry, revocation, scope) is still the caller's to apply.
    /// </summary>
    Key = 0,

    /// <summary>Not a key this host holds. Nothing more is said about it.</summary>
    Unknown = 1,

    /// <summary>An access token this host cannot accept: not its signature, its issuer or its key's tenant.</summary>
    InvalidToken = 2,

    /// <summary>An access token this host issued, for a key it still holds, past its <c>exp</c> on the tenant's clock.</summary>
    ExpiredToken = 3,
}

/// <summary>The verdict on a presented sandbox credential.</summary>
/// <param name="Status">What the credential is.</param>
/// <param name="Key">The key it resolved to; set only when <paramref name="Status"/> is <see cref="SandboxCredentialStatus.Key"/>.</param>
public sealed record SandboxCredentialResolution(SandboxCredentialStatus Status, ApiKey? Key = null);

/// <summary>
/// Turns what a caller presented into the sandbox key it stands for. It is the one place that does so,
/// and every surface that accepts a sandbox credential calls it: mock serving, the partner surface
/// <c>/__sandbox/*</c>, and the request body limit's choice of tenant.
/// </summary>
/// <remarks>
/// <para>
/// It exists because three copies of this decision drifted (#450). The client-credentials grant
/// (ADR 0016) taught mock serving that a token stands in for its key. The partner surface and the body
/// limit still compared the token against key hashes, so a token was an unknown key on one and the
/// wrong tenant's limit on the other. With one resolver, a surface cannot accept a token on terms
/// another surface refuses.
/// </para>
/// <para>
/// A token is accepted only when it is valid on its tenant's clock, its key still exists, and that key
/// still belongs to the tenant the token names. A restore can move a key id to another tenant, and then
/// neither side may win. "Expired" is reported only for a token this host signed for a key it still
/// holds under the same tenant, so it tells a stranger nothing.
/// </para>
/// </remarks>
public static class SandboxCredentials
{
    /// <summary>
    /// The credential a request presents: <c>X-Api-Key</c> when it is non-empty, otherwise the value of an
    /// <c>Authorization: Bearer</c> header (scheme matched case-insensitively, value trimmed), otherwise null.
    /// </summary>
    /// <param name="apiKeyHeader">The first <c>X-Api-Key</c> value, or null.</param>
    /// <param name="authorizationHeader">The first <c>Authorization</c> value, or null.</param>
    public static string? Presented(string? apiKeyHeader, string? authorizationHeader)
    {
        if (apiKeyHeader is { Length: > 0 })
        {
            return apiKeyHeader;
        }

        return authorizationHeader is not null && authorizationHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)
            ? authorizationHeader["Bearer ".Length..].Trim()
            : null;
    }

    /// <summary>Resolves a presented credential to the sandbox key it stands for.</summary>
    /// <param name="presented">What the caller presented (see <see cref="Presented"/>).</param>
    /// <param name="keys">The host's sandbox keys.</param>
    /// <param name="signer">The token signer, or null when the grant is off; a token is then an unknown key.</param>
    /// <param name="oauth">The grant's options; required whenever <paramref name="signer"/> is given.</param>
    /// <param name="tenantNow">The instant a tenant's clock reads, for a token's expiry.</param>
    public static SandboxCredentialResolution Resolve(
        string presented,
        IApiKeyStore keys,
        SandboxTokenSigner? signer,
        SandboxOAuthOptions? oauth,
        Func<TenantId, DateTimeOffset> tenantNow)
    {
        ArgumentNullException.ThrowIfNull(presented);
        ArgumentNullException.ThrowIfNull(keys);
        ArgumentNullException.ThrowIfNull(tenantNow);

        // A dot cannot occur in a key, so the two are never confused (ADR 0016).
        if (signer is not null && SandboxTokenSigner.LooksLikeToken(presented))
        {
            var verdict = signer.Validate(presented, tenantNow, oauth!);   // throws on null itself
            var key = verdict.KeyId is { } keyId ? keys.Get(keyId) : null;
            var sameTenant = key is not null && key.Tenant == verdict.Tenant;
            return verdict.Status switch
            {
                SandboxTokenStatus.Valid when sameTenant => new SandboxCredentialResolution(SandboxCredentialStatus.Key, key),
                SandboxTokenStatus.Expired when sameTenant => new SandboxCredentialResolution(SandboxCredentialStatus.ExpiredToken),
                _ => new SandboxCredentialResolution(SandboxCredentialStatus.InvalidToken),
            };
        }

        var found = keys.GetAll().FirstOrDefault(k => ApiKeyMaterial.Verify(presented, k.Salt, k.Hash));
        return found is null
            ? new SandboxCredentialResolution(SandboxCredentialStatus.Unknown)
            : new SandboxCredentialResolution(SandboxCredentialStatus.Key, found);
    }

    /// <summary>RFC 6750 §3's description for a refused token, the same words on every surface.</summary>
    /// <param name="status"><see cref="SandboxCredentialStatus.InvalidToken"/> or <see cref="SandboxCredentialStatus.ExpiredToken"/>.</param>
    public static string TokenErrorDescription(SandboxCredentialStatus status) => status == SandboxCredentialStatus.ExpiredToken
        ? "The access token has expired."
        : "The access token is not valid.";
}
