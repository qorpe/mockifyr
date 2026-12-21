using System.Security.Cryptography;
using Mockifyr.Core;

namespace Mockifyr.Core.Tests;

/// <summary>
/// The one resolver from a presented sandbox credential to its key (#450): every surface that accepts a
/// key calls it, so these are the rules all of them answer by.
/// </summary>
public sealed class SandboxCredentialsTests
{
    private static readonly SandboxTokenSigner Signer = new(RSA.Create(2048));
    private static readonly SandboxOAuthOptions Options = SandboxOAuthOptions.Default;
    private static readonly DateTimeOffset Now = new(2027, 1, 1, 12, 0, 0, TimeSpan.Zero);

    private sealed class Keys : IApiKeyStore
    {
        private readonly Dictionary<string, ApiKey> _keys = [];

        public void Put(ApiKey key) => _keys[key.Id] = key;

        public ApiKey? Get(string id) => _keys.GetValueOrDefault(id);

        public IReadOnlyList<ApiKey> GetKeys(TenantId tenant) => [.. _keys.Values.Where(k => k.Tenant == tenant)];

        public IReadOnlyList<ApiKey> GetAll() => [.. _keys.Values];

        public bool Remove(string id) => _keys.Remove(id);
    }

    private static (Keys Store, ApiKey Key, string Secret) WithOneKey(string tenant = "acme")
    {
        var (secret, salt, hash) = ApiKeyMaterial.Generate();
        var key = new ApiKey("key-1", new TenantId(tenant), "ci", salt, hash, "mfk_abcd", Now, null);
        var store = new Keys();
        store.Put(key);
        return (store, key, secret);
    }

    private static SandboxCredentialResolution Resolve(string presented, Keys store, DateTimeOffset? at = null, SandboxTokenSigner? signer = null) =>
        SandboxCredentials.Resolve(presented, store, signer ?? Signer, Options, _ => at ?? Now);

    [Theory]
    [InlineData("mfk_key", null, "mfk_key")]
    [InlineData("mfk_key", "Bearer tok", "mfk_key")]
    [InlineData("", "Bearer tok", "tok")]
    [InlineData(null, "Bearer tok", "tok")]
    [InlineData(null, "bEARER  tok  ", "tok")]
    [InlineData(null, "Bearer ", "")]
    [InlineData(null, "Basic dTpw", null)]
    [InlineData(null, "Bearertok", null)]
    [InlineData(null, null, null)]
    public void The_presented_credential_is_the_api_key_header_first_then_a_bearer_value(string? apiKey, string? authorization, string? expected)
    {
        Assert.Equal(expected, SandboxCredentials.Presented(apiKey, authorization));
    }

    [Fact]
    public void A_key_resolves_to_itself()
    {
        var (store, key, secret) = WithOneKey();

        Assert.Equal(new SandboxCredentialResolution(SandboxCredentialStatus.Key, key), Resolve(secret, store));
    }

    [Fact]
    public void A_value_no_key_hashes_to_is_unknown()
    {
        var (store, _, _) = WithOneKey();

        Assert.Equal(new SandboxCredentialResolution(SandboxCredentialStatus.Unknown), Resolve("mfk_not-a-key", store));
    }

    [Fact]
    public void A_valid_token_resolves_to_the_key_it_was_issued_to()
    {
        var (store, key, _) = WithOneKey();
        var token = Signer.Mint(key, null, Now, Options);

        Assert.Equal(new SandboxCredentialResolution(SandboxCredentialStatus.Key, key), Resolve(token, store));
    }

    [Fact]
    public void A_token_is_expired_from_exp_on_the_tenants_clock_and_valid_a_second_before()
    {
        var (store, key, _) = WithOneKey();
        var token = Signer.Mint(key, null, Now, Options);

        Assert.Equal(SandboxCredentialStatus.Key, Resolve(token, store, Now + Options.Lifetime - TimeSpan.FromSeconds(1)).Status);
        Assert.Equal(new SandboxCredentialResolution(SandboxCredentialStatus.ExpiredToken), Resolve(token, store, Now + Options.Lifetime));
    }

    [Fact]
    public void The_tenants_clock_is_asked_for_the_tenant_the_token_names()
    {
        var (store, key, _) = WithOneKey();
        var token = Signer.Mint(key, null, Now, Options);
        var asked = new List<TenantId>();

        SandboxCredentials.Resolve(token, store, Signer, Options, tenant =>
        {
            asked.Add(tenant);
            return Now;
        });

        Assert.Equal([new TenantId("acme")], asked);
    }

    [Fact]
    public void A_token_another_host_signed_is_invalid()
    {
        var (store, key, _) = WithOneKey();
        var foreign = new SandboxTokenSigner(RSA.Create(2048)).Mint(key, null, Now, Options);

        Assert.Equal(new SandboxCredentialResolution(SandboxCredentialStatus.InvalidToken), Resolve(foreign, store));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void A_token_whose_key_is_gone_is_invalid_and_never_said_to_be_expired(bool expired)
    {
        var (store, key, _) = WithOneKey();
        var token = Signer.Mint(key, null, Now, Options);
        store.Remove(key.Id);

        Assert.Equal(
            new SandboxCredentialResolution(SandboxCredentialStatus.InvalidToken),
            Resolve(token, store, expired ? Now + Options.Lifetime : Now));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void A_token_whose_key_now_belongs_to_another_tenant_is_invalid_and_never_said_to_be_expired(bool expired)
    {
        var (store, key, _) = WithOneKey();
        var token = Signer.Mint(key, null, Now, Options);
        store.Put(key with { Tenant = new TenantId("globex") });

        Assert.Equal(
            new SandboxCredentialResolution(SandboxCredentialStatus.InvalidToken),
            Resolve(token, store, expired ? Now + Options.Lifetime : Now));
    }

    [Theory]
    [InlineData("a.b.c")]
    [InlineData("x.y")]
    [InlineData(".")]
    public void Anything_with_a_dot_is_judged_as_a_token_while_the_grant_is_on(string presented)
    {
        var (store, _, _) = WithOneKey();

        Assert.Equal(SandboxCredentialStatus.InvalidToken, Resolve(presented, store).Status);
    }

    [Fact]
    public void Without_the_grant_a_token_is_an_unknown_key()
    {
        var (store, key, _) = WithOneKey();
        var token = Signer.Mint(key, null, Now, Options);

        Assert.Equal(
            new SandboxCredentialResolution(SandboxCredentialStatus.Unknown),
            SandboxCredentials.Resolve(token, store, signer: null, oauth: null, _ => Now));
    }

    [Fact]
    public void A_signer_without_its_options_is_a_programming_error()
    {
        var (store, key, _) = WithOneKey();
        var token = Signer.Mint(key, null, Now, Options);

        Assert.Throws<ArgumentNullException>(() => SandboxCredentials.Resolve(token, store, Signer, oauth: null, _ => Now));
    }

    [Fact]
    public void A_missing_argument_is_refused_by_name()
    {
        var (store, _, secret) = WithOneKey();

        Assert.Equal("presented", Assert.Throws<ArgumentNullException>(() => SandboxCredentials.Resolve(null!, store, Signer, Options, _ => Now)).ParamName);
        Assert.Equal("keys", Assert.Throws<ArgumentNullException>(() => SandboxCredentials.Resolve(secret, null!, Signer, Options, _ => Now)).ParamName);
        Assert.Equal("tenantNow", Assert.Throws<ArgumentNullException>(() => SandboxCredentials.Resolve(secret, store, Signer, Options, null!)).ParamName);
    }

    [Fact]
    public void The_refusal_words_are_rfc_6750s_and_expired_is_said_only_of_an_expired_token()
    {
        Assert.Equal("The access token has expired.", SandboxCredentials.TokenErrorDescription(SandboxCredentialStatus.ExpiredToken));
        Assert.Equal("The access token is not valid.", SandboxCredentials.TokenErrorDescription(SandboxCredentialStatus.InvalidToken));
    }

    [Fact]
    public void A_key_is_matched_by_its_hash_not_by_any_other_field()
    {
        var (store, key, secret) = WithOneKey();
        var (other, otherSalt, otherHash) = ApiKeyMaterial.Generate();
        store.Put(new ApiKey("key-2", new TenantId("globex"), "other", otherSalt, otherHash, "mfk_efgh", Now, null));

        Assert.Equal(key, Resolve(secret, store).Key);
        Assert.Equal(new TenantId("globex"), Resolve(other, store).Key!.Tenant);
        Assert.Equal(SandboxCredentialStatus.Unknown, Resolve(key.Id, store).Status);
    }
}
