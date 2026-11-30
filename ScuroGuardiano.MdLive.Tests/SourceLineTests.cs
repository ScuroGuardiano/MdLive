using Markdig;
using Microsoft.Extensions.Logging.Abstractions;
using ScuroGuardiano.MdLive.ConfigBase;

namespace ScuroGuardiano.MdLive.Tests;

public class SourceLineTests
{
    private static async Task<string> Render(string markdown)
    {
        var configurator = new MdLiveConfigurator(NullLogger<MdLiveConfigurator>.Instance);
        var pipeline = await configurator.CreateMarkdownPipeline();
        var document = Markdig.Markdown.Parse(markdown, pipeline);
        await configurator.TransformMarkdownDocument(document);
        return document.ToHtml(pipeline);
    }

    [Fact]
    public async Task Blocks_HaveTheirLine()
    {
        var html = await Render("# Title\n\nParagraph\n");

        Assert.Contains("""<h1 id="title" data-line="1" data-line-end="1">""", html);
        Assert.Contains("""<p data-line="3" """, html);
    }

    // Tekst pod obrazkiem w tym samym akapicie: podgląd potrzebuje linii obrazka, żeby wiedzieć, gdzie zaczyna się następna
    [Fact]
    public async Task Images_HaveTheirOwnLine()
    {
        var html = await Render("Intro\n\nText above\n![big](big.png)\nText below\n");

        Assert.Contains("""<p data-line="3" """, html);
        Assert.Contains("""<img src="big.png" data-line="4" alt="big" />""", html);
    }

    [Fact]
    public async Task ImagesInsideLinksAndLists_HaveTheirLine()
    {
        var html = await Render("- item\n\n  [![a](a.png)](https://example.com)\n");

        Assert.Contains("""<img src="a.png" data-line="3" alt="a" />""", html);
    }

    // Koniec bloku: podgląd rozkłada linie (i wiersze zawiniętej linii) na wysokość bloku, a puste linie na odstęp
    [Theory]
    [InlineData("# Title\n\nFirst\nsecond\nthird\n\n\n", """<p data-line="3" data-line-end="5">""")]
    [InlineData("Intro\n\n- one\n- two\n  continued\n", """<ul data-line="3" data-line-end="5">""")]
    [InlineData("Intro\n\n```\na\nb\n```\n", """data-line="3" data-line-end="6">""")]
    [InlineData("Intro\n\n```\na\nb", """data-line="3" data-line-end="5">""")]
    [InlineData("Intro\n\n> quote\n> more\n", """<blockquote data-line="3" data-line-end="4">""")]
    [InlineData("A long paragraph on one line\n\nNext\n", """<p data-line="1" data-line-end="1">""")]
    [InlineData("- one\n- two\n  continued\n\nAfter\n", """<li data-line="2" data-line-end="3">""")]
    public async Task Blocks_HaveTheirEndLine(string markdown, string expected)
    {
        var html = await Render(markdown);

        Assert.Contains(expected, html);
    }
}
