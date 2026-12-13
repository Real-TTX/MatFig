using System.Globalization;
using System.Text.RegularExpressions;
using MatFig.Data;
using Microsoft.AspNetCore.Html;

namespace MatFig.Services;

/// <summary>Small helpers for the markup of the toolkit: icons, the logo, names, numbers, areas and lengths.</summary>
public static partial class Ui
{
    public const string AppId = "matfig";
    public const string AppName = "MatFig";

    /// <summary>The accent: walnut (white text on it reaches 5.6:1; the nearest app colour, MatGit's bronze, is 0.56 away in OKLab x 10).</summary>
    public const string Accent = "#8b5e3c";

    [GeneratedRegex("^[a-z0-9-]+$")]
    private static partial Regex NameRegex();

    [GeneratedRegex("^#[0-9a-fA-F]{6}$")]
    private static partial Regex ColourRegex();

    /// <summary>An icon from the page's inline sprite (the toolkit's and the app's own).</summary>
    public static IHtmlContent Icon(string name, string? extraClass = null, string? colour = null)
    {
        if (!NameRegex().IsMatch(name))
        {
            throw new ArgumentException($"'{name}' is not an icon name.", nameof(name));
        }

        var cls = string.IsNullOrEmpty(extraClass) ? "mat-icon" : $"mat-icon {extraClass}";
        var data = IsColour(colour) ? $" data-colour=\"{colour}\"" : string.Empty;
        return new HtmlString($"<svg class=\"{cls}\"{data} aria-hidden=\"true\" focusable=\"false\"><use href=\"#mat-i-{name}\"></use></svg>");
    }

    public static bool IsColour(string? value) => value is not null && ColourRegex().IsMatch(value);

    /// <summary>The logo of the menu and the sign-in: the mark of MatFig (a room seen from above on the accent).</summary>
    public static IHtmlContent Logo(string size = "md")
        => new HtmlString($"<span class=\"mat-logo mat-logo--{size} mr-logo\" role=\"img\" aria-label=\"{AppName}\"><svg class=\"mat-icon\" aria-hidden=\"true\" focusable=\"false\"><use href=\"#mat-i-matfig\"></use></svg></span>");

    public static string Initials(string name)
    {
        var letters = string.Concat(name.Split(' ', StringSplitOptions.RemoveEmptyEntries).Take(2).Select(p => char.ToUpperInvariant(p[0])));
        return letters.Length == 0 ? "?" : letters;
    }

    /// <summary>An area in square metres as it is shown: "18,4 m²".</summary>
    public static string Area(double m2) => $"{Number(m2, 1)} m²";

    /// <summary>A length in centimetres as it is shown: "4,25 m" from one metre on, else "85 cm".</summary>
    public static string Length(double cm) => Math.Abs(cm) >= 100 ? $"{Number(cm / 100, 2)} m" : $"{Number(cm, 0)} cm";

    /// <summary>A number as it is shown: no decimals when it is whole, one or two otherwise (with the decimal sign of the language).</summary>
    public static string Number(double value, int decimals = 1)
    {
        var rounded = Math.Round(value, decimals);
        var culture = Localization.Languages.IsGerman ? CultureInfo.GetCultureInfo("de-DE") : CultureInfo.GetCultureInfo("en-GB");
        return Math.Abs(rounded % 1) < 1e-9 ? rounded.ToString("0", culture) : rounded.ToString("0." + new string('#', decimals), culture);
    }

    /// <summary>A share in percent: "42 %" / "42%".</summary>
    public static string Percent(double value) => Localization.Languages.IsGerman ? $"{Number(value)} %" : $"{Number(value)}%";

    /// <summary>A number for an attribute (always invariant: <c>data-value="42.5"</c>).</summary>
    public static string Invariant(double value) => value.ToString("0.##", CultureInfo.InvariantCulture);
}
