using System.Text.Json;
using MatFig.Data;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Ai;

/// <summary>
/// The settings of the AI of the installation (kept as JSON in <c>SystemSetting.AiSettings</c>): whether it is on, the instructions of the site and the limits that keep the costs in check.
/// A limit of 0 means: no limit. The defaults are for settings that were never saved. The instructions are layers (see <see cref="AiInstructions"/>): the operator's
/// (the variable <c>MATFIG_AI_OPERATOR</c>, e.g. from a cloud) with an addition per action, the instruction of the site (empty = the built-in text), the fixed part and the situation.
/// </summary>
public sealed class AiSettings
{
    public bool Enabled { get; set; } = true;

    /// <summary>The instruction of the site ("we design for banking apps: calm, accessible, AA contrast"). Empty = the built-in text <see cref="AiInstructions.DefaultSite"/>.</summary>
    public string Instruction { get; set; } = string.Empty;

    /// <summary>The addition of the operator for generating a screen from a request.</summary>
    public string GenerateInstruction { get; set; } = string.Empty;

    /// <summary>The addition of the operator for turning a picture into a screen.</summary>
    public string FromImageInstruction { get; set; } = string.Empty;

    /// <summary>The addition of the operator for changing a design by a request.</summary>
    public string EditInstruction { get; set; } = string.Empty;

    /// <summary>
    /// Personal data: the names and descriptions of a project and a file go to the model only when this is on. Off, the model sees the design (pages, frames, layers, styles)
    /// and the request, nothing that names a customer or a project.
    /// </summary>
    public bool SendProjectDetails { get; set; }

    /// <summary>Tokens one person may use per day. A screen costs about 5 000 to 30 000 tokens (the instruction, the design, the answer; a picture more).</summary>
    public int UserDailyTokens { get; set; } = 500_000;

    /// <summary>Tokens one person may use per month.</summary>
    public int UserMonthlyTokens { get; set; } = 5_000_000;

    /// <summary>Tokens all people together may use per month.</summary>
    public int MonthlyTokens { get; set; } = 50_000_000;

    /// <summary>Calls one address may make per minute.</summary>
    public int PerMinutePerAddress { get; set; } = 10;

    /// <summary>The length cap of one answer (a reasoning model thinks inside it, so it is generous).</summary>
    public int MaxTokens { get; set; } = 16_000;

    /// <summary>How long a call may take; thinking models need minutes.</summary>
    public int TimeoutSeconds { get; set; } = 280;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static AiSettings Parse(string? json)
    {
        try
        {
            return JsonSerializer.Deserialize<AiSettings>(string.IsNullOrWhiteSpace(json) ? "{}" : json, Json) ?? new AiSettings();
        }
        catch (JsonException)
        {
            return new AiSettings();
        }
    }

    public string ToJson() => JsonSerializer.Serialize(this, Json);

    /// <summary>The addition of the operator for an action (empty for a test).</summary>
    public string ActionInstruction(AiAction action) => action switch
    {
        AiAction.Generate => GenerateInstruction,
        AiAction.FromImage => FromImageInstruction,
        AiAction.Edit => EditInstruction,
        _ => string.Empty,
    };

    /// <summary>The settings as they are saved (no right needed to read them: they hold no secret).</summary>
    public static async Task<AiSettings> LoadAsync(AppDbContext db, CancellationToken ct = default)
        => Parse(await db.SystemSettings.AsNoTracking().Where(s => s.Id == 1).Select(s => s.AiSettings).FirstOrDefaultAsync(ct));
}
