using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Services;
using MatFig.Services.Auth;
using MatFig.Services.Designs;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Tests;

/// <summary>The business layer of the designs on PostgreSQL: owners only (an administrator too sees nothing of others), saving with revisions, versions, comments of owners and guests, the link, the journal of the AI, images, housekeeping, the data of a person.</summary>
public sealed class DesignTests
{
    /// <summary>A PNG of 2 × 1 pixels (the header is what the check reads).</summary>
    private static readonly byte[] Png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, (byte)'I', (byte)'H', (byte)'D', (byte)'R', 0, 0, 0, 2, 0, 0, 0, 1, 8, 6, 0, 0, 0];

    private static async Task<(long Owner, long Admin)> PeopleAsync(TestDatabase database)
        => ((await database.AddUserAsync("Owner")).Id, (await database.AddUserAsync("Admin", UserRole.Admin)).Id);

    private static async Task<(Project Project, DesignFile File)> FileAsync(AppDbContext db, long owner, string template = FileTemplates.Starter)
    {
        var project = (await ProjectService.CreateAsync(db, owner, new ProjectInput("App", "An app", "#5B47E0"))).Value!;
        var file = (await FileService.CreateAsync(db, owner, project.Id, null, template)).Value!;
        return (project, file);
    }

    private static JsonObject Doc(string json) => FileContent.Parse(json)!.AsObject();

    [DbFact]
    public async Task A_project_and_its_files_belong_to_their_owner_only_an_administrator_has_no_access()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, admin) = await PeopleAsync(database);
        var (project, file) = await FileAsync(db, owner);
        Assert.Equal("#5b47e0", project.Color);
        var image = (await ImageService.UploadAsync(db, owner, file.Id, "Photo", Png)).Value!;
        await VersionService.CreateAsync(db, owner, file.Id, "First", null);

        Assert.Null(await ProjectService.GetAsync(db, admin, project.Id));
        Assert.Null(await ProjectService.HeaderAsync(db, admin, project.Id));
        Assert.Empty((await ProjectService.ListAsync(db, admin, new ProjectQuery(null, "changed", true), 1, 24)).Rows);
        Assert.True((await ProjectService.UpdateAsync(db, admin, project.Id, new ProjectInput("Mine", null, null))).NotAllowed);
        Assert.True((await ProjectService.DeleteAsync(db, admin, project.Id)).NotAllowed);

        Assert.Null(await FileService.GetAsync(db, admin, file.Id));
        Assert.Null(await FileService.OpenAsync(db, admin, file.Id));
        Assert.Null(await FileService.DetailsAsync(db, admin, file.Id));
        Assert.Null(await FileService.ThumbnailAsync(db, admin, file.Id));
        Assert.Empty((await FileService.ListAsync(db, admin, null, new FileQuery(null, "opened", true), 1, 24)).Rows);
        Assert.True((await FileService.CreateAsync(db, admin, project.Id, "Mine", FileTemplates.Empty)).NotAllowed);
        Assert.True((await FileService.UpdateAsync(db, admin, file.Id, new FileInput("Mine", project.Id))).NotAllowed);
        Assert.True((await FileService.DuplicateAsync(db, admin, file.Id, "copy")).NotAllowed);
        Assert.True((await FileService.DeleteAsync(db, admin, file.Id)).NotAllowed);
        Assert.True((await FileService.SaveAsync(db, admin, file.Id, file.Revision, Doc(file.Content), force: true)).NotAllowed);

        Assert.Null(await ImageService.ListAsync(db, admin, file.Id));
        Assert.Null(await ImageService.GetAsync(db, admin, image.Id));
        Assert.True((await ImageService.UploadAsync(db, admin, file.Id, "x", Png)).NotAllowed);
        Assert.Null(await VersionService.ListAsync(db, admin, file.Id));
        Assert.True((await VersionService.CreateAsync(db, admin, file.Id, "Mine", null)).NotAllowed);
        Assert.Null(await CommentService.ListAsync(db, admin, file.Id));
        Assert.True((await CommentService.AddAsync(db, admin, file.Id, new CommentInput("page-screens", null, 1, 1, "Hi"))).NotAllowed);
        Assert.Null(await ShareService.GetAsync(db, admin, file.Id));
        Assert.True((await ShareService.UpdateAsync(db, admin, file.Id, new ShareSettings(true, true, true, true, true, null))).NotAllowed);
        Assert.Null(await JournalService.ListAsync(db, admin, file.Id));

        // the owner sees all of it
        Assert.NotNull(await ImageService.GetAsync(db, owner, image.Id));
        var mine = await FileService.ListAsync(db, owner, null, new FileQuery("app", "opened", true), 1, 24);
        Assert.Equal(file.Id, Assert.Single(mine.Rows).Id);
        var details = await FileService.DetailsAsync(db, owner, file.Id);
        Assert.Equal(2, details!.Summary.Pages);
        Assert.Equal(1, details.Versions);
        var projects = await ProjectService.ListAsync(db, owner, new ProjectQuery("app", "changed", true), 1, 24);
        Assert.Equal(1, Assert.Single(projects.Rows).Files);
    }

    [DbFact]
    public async Task A_save_from_an_old_revision_is_stale_unless_forced_and_the_check_corrects_what_it_must()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, _) = await PeopleAsync(database);
        var (_, file) = await FileAsync(db, owner, FileTemplates.Empty);
        Assert.Equal(0, file.Revision);

        var doc = Doc(file.Content);
        ((JsonArray)doc["pages"]![0]!["children"]!).Add(new JsonObject { ["id"] = "r1", ["type"] = "rect", ["name"] = "Box", ["x"] = 10, ["y"] = 10, ["width"] = 50, ["height"] = 40 });
        var first = await FileService.SaveAsync(db, owner, file.Id, 0, doc, force: false);
        Assert.True(first.Ok);
        Assert.Equal(1, first.Value!.Revision);
        Assert.Null(first.Value.Doc);

        // the conditional write sets the audit columns as SaveChanges would: the file and its project are "updated" by the owner
        var row = await db.Files.AsNoTracking().SingleAsync(f => f.Id == file.Id);
        Assert.Equal(SoftEntity.Updated, row.UpdateState);
        Assert.Equal<long?>(owner, row.UpdateUserId);
        var project = await db.Projects.AsNoTracking().SingleAsync(p => p.Id == file.ProjectId);
        Assert.Equal(SoftEntity.Updated, project.UpdateState);
        Assert.Equal<long?>(owner, project.UpdateUserId);

        // another tab still on revision 0: stale, nothing written
        var other = Doc(file.Content);
        var stale = await FileService.SaveAsync(db, owner, file.Id, 0, other, force: false);
        Assert.True(stale.Conflict);
        Assert.Equal(1, stale.Value!.Revision);
        Assert.Contains("\"r1\"", (await FileService.ContentAsync(db, owner, file.Id))!.Content, StringComparison.Ordinal);

        // "keep mine": forced, and the check answers the document it corrected
        ((JsonArray)other["pages"]![0]!["children"]!).Add(new JsonObject { ["id"] = "e1", ["type"] = "ellipse", ["x"] = 0, ["y"] = 0, ["width"] = 9, ["height"] = 9, ["opacity"] = 7, ["secret"] = true });
        var forced = await FileService.SaveAsync(db, owner, file.Id, 0, other, force: true);
        Assert.True(forced.Ok);
        Assert.Equal(2, forced.Value!.Revision);
        Assert.NotNull(forced.Value.Doc);
        Assert.DoesNotContain("secret", forced.Value.Doc, StringComparison.Ordinal);
        var stored = await FileService.ContentAsync(db, owner, file.Id);
        Assert.Equal(2, stored!.Revision);
        Assert.DoesNotContain("\"r1\"", stored.Content, StringComparison.Ordinal);
        Assert.Contains("\"e1\"", stored.Content, StringComparison.Ordinal);
        Assert.Contains("<svg", (await FileService.ThumbnailAsync(db, owner, file.Id))!, StringComparison.Ordinal);

        // too large: refused, nothing written
        var pages = new JsonArray();
        for (var i = 0; i <= FileContent.MaxPages; i++)
        {
            pages.Add(new JsonObject { ["id"] = $"p{i}", ["name"] = "P", ["children"] = new JsonArray() });
        }

        var large = await FileService.SaveAsync(db, owner, file.Id, 2, new JsonObject { ["version"] = 1, ["pages"] = pages }, force: false);
        Assert.True(large.TooLarge);
        Assert.Equal(2, (await FileService.ContentAsync(db, owner, file.Id))!.Revision);
        Assert.False((await FileService.SaveAsync(db, owner, file.Id, 2, new JsonArray(), force: false)).Ok);
    }

    [DbFact]
    public async Task Versions_keep_a_state_and_a_restore_keeps_the_current_one_first()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, _) = await PeopleAsync(database);
        var (_, file) = await FileAsync(db, owner, FileTemplates.Mobile);

        var named = await VersionService.CreateAsync(db, owner, file.Id, "  Before the redesign ", "The first idea");
        Assert.True(named.Ok);
        Assert.Equal("Before the redesign", named.Value!.Name);
        Assert.False((await VersionService.CreateAsync(db, owner, file.Id, " ", null)).Ok);

        // two saves within the hour: the state before the first one is kept once as an automatic version (a file that was never saved has none)
        var doc = Doc(file.Content);
        doc["pages"]![0]!["name"] = "Changed";
        Assert.True((await FileService.SaveAsync(db, owner, file.Id, 0, doc, false)).Ok);
        doc["pages"]![0]!["name"] = "Changed again";
        Assert.True((await FileService.SaveAsync(db, owner, file.Id, 1, doc, false)).Ok);
        doc["pages"]![0]!["name"] = "And again";
        Assert.True((await FileService.SaveAsync(db, owner, file.Id, 2, doc, false)).Ok);
        var versions = (await VersionService.ListAsync(db, owner, file.Id))!;
        Assert.Equal(2, versions.Count);
        var auto = Assert.Single(versions, v => v.IsAuto);
        Assert.Equal(1, auto.Revision);
        Assert.Equal("Automatic version", Localization.Languages.In("en", () => auto.Title));

        var restored = await VersionService.RestoreAsync(db, owner, file.Id, named.Value.Id);
        Assert.True(restored.Ok);
        Assert.Equal(4, restored.Value!.Revision);
        Assert.Contains("iPhone 15", restored.Value.Doc!, StringComparison.Ordinal);
        Assert.DoesNotContain("And again", restored.Value.Doc!, StringComparison.Ordinal);
        versions = (await VersionService.ListAsync(db, owner, file.Id))!;
        Assert.Equal(3, versions.Count);
        Assert.Contains("And again", await db.Versions.Where(v => v.Id == versions[0].Id).Select(v => v.Content).FirstAsync(), StringComparison.Ordinal);

        Assert.True((await VersionService.DeleteAsync(db, owner, file.Id, named.Value.Id)).Ok);
        Assert.True((await VersionService.RestoreAsync(db, owner, file.Id, named.Value.Id)).NotAllowed);
    }

    [DbFact]
    public async Task Guests_have_their_own_share_of_the_comments_and_never_block_the_owner()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, _) = await PeopleAsync(database);
        var (_, file) = await FileAsync(db, owner);
        await ShareService.UpdateAsync(db, owner, file.Id, new ShareSettings(true, true, true, true, true, null));
        var guest = new CommentInput("page-screens", "home", 10, 10, "Spam", null, "Bot");
        db.Comments.AddRange(Enumerable.Range(0, CommentService.GuestPerFilePerDay)
            .Select(_ => new DesignComment { FileId = file.Id, PageId = "page-screens", Text = "Spam", GuestName = "Bot", GuestHash = "h" }));
        await db.SaveChangesAsync();

        // the guests' day is used up; the owner still comments
        Assert.False((await CommentService.AddGuestAsync(db, file.Token, guest, "h")).Ok);
        Assert.True((await CommentService.AddAsync(db, owner, file.Id, new CommentInput("page-screens", null, 1, 1, "Still mine"))).Ok);

        // deleted spam frees the file's room at once (the guests' day stays counted)
        foreach (var id in await db.Comments.Where(c => c.GuestName != null).Select(c => c.Id).ToListAsync())
        {
            Assert.True((await CommentService.DeleteAsync(db, owner, file.Id, id)).Ok);
        }

        Assert.Equal(1, await db.Comments.CountAsync(c => c.FileId == file.Id));
        Assert.False((await CommentService.AddGuestAsync(db, file.Token, guest, "h")).Ok);
        await db.Comments.IgnoreQueryFilters().Where(c => c.GuestName != null).ExecuteUpdateAsync(s => s.SetProperty(c => c.CreateDate, DateTime.UtcNow.AddDays(-2)));
        Assert.True((await CommentService.AddGuestAsync(db, file.Token, guest, "h")).Ok);
    }

    [DbFact]
    public async Task Layers_pasted_from_another_file_bring_copies_of_their_images_of_the_same_person_only()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, admin) = await PeopleAsync(database);
        var (project, from) = await FileAsync(db, owner);
        var to = (await FileService.CreateAsync(db, owner, project.Id, "Target", FileTemplates.Empty)).Value!;
        var image = (await ImageService.UploadAsync(db, owner, from.Id, "Photo", Png)).Value!;
        var (_, foreign) = await FileAsync(db, admin);
        var foreignImage = (await ImageService.UploadAsync(db, admin, foreign.Id, "Theirs", Png)).Value!;

        var outcome = await ImageService.ImportAsync(db, owner, to.Id, [image.Id, foreignImage.Id, 999_999]);
        Assert.True(outcome.Ok);
        var copy = Assert.Single(outcome.Value!);
        Assert.Equal(image.Id, copy.Key);
        Assert.NotEqual(image.Id, copy.Value);
        Assert.Contains(copy.Value, await ImageService.IdsAsync(db, to.Id));
        Assert.True((await ImageService.ImportAsync(db, admin, to.Id, [image.Id])).NotAllowed);
    }

    [DbFact]
    public async Task Comments_of_the_owner_and_of_guests_through_the_link()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, _) = await PeopleAsync(database);
        var (_, file) = await FileAsync(db, owner);

        var root = await CommentService.AddAsync(db, owner, file.Id, new CommentInput("page-screens", "login", 120, 80, "  The button needs more contrast. "));
        Assert.True(root.Ok);
        Assert.Equal("The button needs more contrast.", root.Value!.Text);
        Assert.Equal("Owner", root.Value.Author);
        Assert.False((await CommentService.AddAsync(db, owner, file.Id, new CommentInput("nowhere", null, 0, 0, "Hi"))).Ok);
        Assert.False((await CommentService.AddAsync(db, owner, file.Id, new CommentInput("page-screens", "login-signin", 0, 0, "Not a top-level frame"))).Ok);
        Assert.False((await CommentService.AddAsync(db, owner, file.Id, new CommentInput("page-screens", null, 0, 0, "   "))).Ok);

        // a guest only while the link is on and shares the comments
        var guest = new CommentInput("page-screens", "home", 10, 10, "Love it", null, "Client");
        Assert.True((await CommentService.AddGuestAsync(db, file.Token, guest, "hash")).NotAllowed);
        Assert.Null(await CommentService.SharedListAsync(db, file.Token));
        await ShareService.UpdateAsync(db, owner, file.Id, new ShareSettings(true, true, true, true, true, null));
        Assert.False((await CommentService.AddGuestAsync(db, file.Token, guest with { Name = " " }, "hash")).Ok);
        var byGuest = await CommentService.AddGuestAsync(db, file.Token, guest, "hash-of-today");
        Assert.True(byGuest.Ok);
        Assert.True(byGuest.Value!.IsGuest);
        Assert.Equal("Client", byGuest.Value.Author);
        Assert.Equal("hash-of-today", await db.Comments.Where(c => c.Id == byGuest.Value.Id).Select(c => c.GuestHash).FirstAsync());

        // a reply to a reply answers the root, at the place of the root
        var reply = await CommentService.AddGuestAsync(db, file.Token, new CommentInput(null, null, 0, 0, "Agreed", root.Value.Id, "Client"), "hash-of-today");
        var answer = await CommentService.AddAsync(db, owner, file.Id, new CommentInput(null, null, 0, 0, "Done", reply.Value!.Id));
        Assert.Equal(root.Value.Id, answer.Value!.ParentId);
        Assert.Equal("login", answer.Value.NodeId);
        var threads = (await CommentService.ListAsync(db, owner, file.Id))!;
        Assert.Equal(2, threads.Count);
        Assert.Equal(2, threads.Single(t => t.Id == root.Value.Id).Replies.Count);
        Assert.Equal(2, (await CommentService.SharedListAsync(db, file.Token))!.Count);

        // only the owner resolves (roots only) and deletes; a root takes its replies
        Assert.True((await CommentService.ResolveAsync(db, owner, file.Id, root.Value.Id, true)).Ok);
        Assert.False((await CommentService.ResolveAsync(db, owner, file.Id, answer.Value.Id, true)).Ok);
        Assert.Equal(1, await CommentService.OpenCountAsync(db, owner, file.Id));
        Assert.True((await CommentService.DeleteAsync(db, owner, file.Id, root.Value.Id)).Ok);
        Assert.Single((await CommentService.ListAsync(db, owner, file.Id))!);
        Assert.Equal(0, await db.Comments.CountAsync(c => c.ParentId == root.Value.Id));

        // the owner switches the comments off: the guests see none and write none
        await ShareService.UpdateAsync(db, owner, file.Id, new ShareSettings(true, true, false, true, true, null));
        Assert.Null(await CommentService.SharedListAsync(db, file.Token));
        Assert.True((await CommentService.AddGuestAsync(db, file.Token, guest, "hash")).NotAllowed);
    }

    [DbFact]
    public async Task The_link_works_only_while_it_is_on_and_not_expired_and_a_new_token_ends_the_old_one()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, _) = await PeopleAsync(database);
        var (_, file) = await FileAsync(db, owner);
        var image = (await ImageService.UploadAsync(db, owner, file.Id, "Photo", Png)).Value!;

        Assert.Null(await ShareService.SharedAsync(db, file.Token));
        Assert.Null(await ImageService.GetSharedAsync(db, file.Token, image.Id));

        var on = await ShareService.UpdateAsync(db, owner, file.Id, new ShareSettings(true, false, true, false, true, DateTime.UtcNow.AddDays(7)));
        Assert.True(on.Value!.Works);
        var shared = await ShareService.SharedAsync(db, file.Token);
        Assert.NotNull(shared);
        Assert.False(shared!.Inspect);
        Assert.False(shared.Export);
        Assert.NotNull(await ImageService.GetSharedAsync(db, file.Token, image.Id));
        Assert.NotNull(await ShareService.SharedThumbnailAsync(db, file.Token));

        // an expiry in the past is refused; one that passed ends the link
        Assert.False((await ShareService.UpdateAsync(db, owner, file.Id, new ShareSettings(true, true, true, true, true, DateTime.UtcNow.AddMinutes(-1)))).Ok);
        await db.Files.Where(f => f.Id == file.Id).ExecuteUpdateAsync(s => s.SetProperty(f => f.ShareExpires, DateTime.UtcNow.AddSeconds(-1)));
        Assert.Null(await ShareService.SharedAsync(db, file.Token));
        Assert.True((await ShareService.GetAsync(db, owner, file.Id))!.Expired);

        await ShareService.UpdateAsync(db, owner, file.Id, new ShareSettings(true, true, true, true, true, null));
        var oldToken = (await ShareService.GetAsync(db, owner, file.Id))!.Token;
        Assert.NotNull(await ShareService.SharedAsync(db, oldToken));
        var renewed = await ShareService.NewTokenAsync(db, owner, file.Id);
        Assert.NotEqual(oldToken, renewed.Value!.Token);
        Assert.Null(await ShareService.SharedAsync(db, oldToken));
        Assert.NotNull(await ShareService.SharedAsync(db, renewed.Value.Token));

        // off, or the file deleted: gone
        await ShareService.UpdateAsync(db, owner, file.Id, new ShareSettings(false, true, true, true, true, null));
        Assert.Null(await ShareService.SharedAsync(db, renewed.Value.Token));
        await ShareService.UpdateAsync(db, owner, file.Id, new ShareSettings(true, true, true, true, true, null));
        Assert.True((await FileService.DeleteAsync(db, owner, file.Id)).Ok);
        Assert.Null(await ShareService.SharedAsync(db, renewed.Value.Token));
    }

    [DbFact]
    public async Task The_journal_of_the_AI_undoes_the_newest_change_first()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, admin) = await PeopleAsync(database);
        var (_, created) = await FileAsync(db, owner, FileTemplates.Empty);

        // two changes of the AI, each stored and written down
        var file = await db.Files.FirstAsync(f => f.Id == created.Id);
        var before1 = file.Content;
        var after1 = Doc(file.Content);
        after1["pages"]![0]!["name"] = "By the AI 1";
        Assert.True(await FileService.StoreAsync(db, owner, file, FileContent.Normalize(after1, null).Json!));
        var entry1 = await JournalService.RecordAsync(db, file, null, "First", before1, owner);
        var before2 = file.Content;
        var after2 = Doc(file.Content);
        after2["pages"]![0]!["name"] = "By the AI 2";
        Assert.True(await FileService.StoreAsync(db, owner, file, FileContent.Normalize(after2, null).Json!));
        var entry2 = await JournalService.RecordAsync(db, file, null, "Second", before2, owner);
        Assert.Equal(2, file.Revision);

        var list = (await JournalService.ListAsync(db, owner, file.Id))!;
        Assert.Equal([entry2.Id, entry1.Id], list.Select(e => e.Id));
        Assert.True(list[0].CanUndo);
        Assert.False(list[1].CanUndo);

        Assert.False((await JournalService.UndoAsync(db, owner, entry1.Id)).Ok);
        Assert.True((await JournalService.UndoAsync(db, admin, entry2.Id)).NotAllowed);
        var undone = await JournalService.UndoAsync(db, owner, entry2.Id);
        Assert.True(undone.Ok);
        Assert.False(undone.Value!.LostLaterChanges);
        Assert.Contains("By the AI 1", undone.Value.File.Doc!, StringComparison.Ordinal);
        Assert.False((await JournalService.UndoAsync(db, owner, entry2.Id)).Ok);

        // a save by hand after the change: the undo says it threw that away
        var doc = Doc((await FileService.ContentAsync(db, owner, file.Id))!.Content);
        doc["pages"]![0]!["name"] = "By hand";
        Assert.True((await FileService.SaveAsync(db, owner, file.Id, 3, doc, false)).Ok);
        var second = await JournalService.UndoAsync(db, owner, entry1.Id);
        Assert.True(second.Ok);
        Assert.True(second.Value!.LostLaterChanges);
        Assert.DoesNotContain("By the AI", second.Value.File.Doc!, StringComparison.Ordinal);
    }

    [DbFact]
    public async Task A_duplicate_has_copies_of_the_images_and_a_deleted_project_hides_its_files()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, _) = await PeopleAsync(database);
        var (project, file) = await FileAsync(db, owner, FileTemplates.Empty);
        var image = (await ImageService.UploadAsync(db, owner, file.Id, "Photo", Png)).Value!;
        Assert.Equal((2, 1, "image/png"), (image.Width, image.Height, image.ContentType));
        Assert.False((await ImageService.UploadAsync(db, owner, file.Id, "Vector", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>"u8.ToArray())).Ok);

        var doc = Doc(file.Content);
        ((JsonArray)doc["pages"]![0]!["children"]!).Add(new JsonObject
        {
            ["id"] = "pic", ["type"] = "rect", ["name"] = "Picture", ["x"] = 0, ["y"] = 0, ["width"] = 2, ["height"] = 1,
            ["fills"] = new JsonArray(new JsonObject { ["type"] = "image", ["imageId"] = image.Id }),
        });
        var saved = await FileService.SaveAsync(db, owner, file.Id, 0, doc, false);
        Assert.Null(saved.Value!.Doc);

        var copy = await FileService.DuplicateAsync(db, owner, file.Id, "copy");
        Assert.True(copy.Ok);
        Assert.Equal(file.Name + " (copy)", copy.Value!.Name);
        var copied = Assert.Single((await ImageService.ListAsync(db, owner, copy.Value.Id))!);
        Assert.NotEqual(image.Id, copied.Id);
        var ids = FileContent.ImageIds(FileContent.Parse((await FileService.ContentAsync(db, owner, copy.Value.Id))!.Content));
        Assert.Equal([copied.Id], ids);
        Assert.False(copy.Value.ShareOn);
        Assert.NotEqual(file.Token, copy.Value.Token);

        // the image of the other file is refused in this one
        var foreign = Doc(file.Content);
        ((JsonArray)foreign["pages"]![0]!["children"]!).Add(new JsonObject
        {
            ["id"] = "pic2", ["type"] = "rect", ["x"] = 0, ["y"] = 0, ["width"] = 2, ["height"] = 1,
            ["fills"] = new JsonArray(new JsonObject { ["type"] = "image", ["imageId"] = copied.Id }),
        });
        var refused = await FileService.SaveAsync(db, owner, file.Id, 1, foreign, false);
        Assert.NotNull(refused.Value!.Doc);
        Assert.DoesNotContain($"\"imageId\":{copied.Id}", refused.Value.Doc, StringComparison.Ordinal);

        Assert.True((await ProjectService.DeleteAsync(db, owner, project.Id)).Ok);
        Assert.Empty((await FileService.ListAsync(db, owner, null, new FileQuery(null, "opened", true), 1, 24)).Rows);
        Assert.Null(await FileService.GetAsync(db, owner, file.Id));
        Assert.Null(await ImageService.GetAsync(db, owner, image.Id));
    }

    [DbFact]
    public async Task The_housekeeping_removes_unused_images_old_automatic_versions_and_long_deleted_files()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, _) = await PeopleAsync(database);
        var (_, file) = await FileAsync(db, owner, FileTemplates.Empty);
        var used = (await ImageService.UploadAsync(db, owner, file.Id, "Used", Png)).Value!;
        var unused = (await ImageService.UploadAsync(db, owner, file.Id, "Unused", Png)).Value!;
        var fresh = (await ImageService.UploadAsync(db, owner, file.Id, "Fresh", Png)).Value!;
        var doc = Doc(file.Content);
        ((JsonArray)doc["pages"]![0]!["children"]!).Add(new JsonObject
        {
            ["id"] = "pic", ["type"] = "rect", ["x"] = 0, ["y"] = 0, ["width"] = 2, ["height"] = 1,
            ["fills"] = new JsonArray(new JsonObject { ["type"] = "image", ["imageId"] = used.Id }),
        });
        Assert.True((await FileService.SaveAsync(db, owner, file.Id, 0, doc, false)).Ok);
        var old = DateTime.UtcNow.AddDays(-2);
        await db.Images.Where(i => i.Id != fresh.Id).ExecuteUpdateAsync(s => s.SetProperty(i => i.CreateDate, old));

        for (var i = 0; i < VersionService.KeepAuto + 5; i++)
        {
            db.Versions.Add(new DesignVersion { FileId = file.Id, Content = file.Content, Revision = i, IsAuto = true });
        }

        await db.SaveChangesAsync();
        var gone = (await FileService.CreateAsync(db, owner, file.ProjectId, "Gone", FileTemplates.Empty)).Value!;
        await FileService.DeleteAsync(db, owner, gone.Id);
        await db.Files.IgnoreQueryFilters().Where(f => f.Id == gone.Id).ExecuteUpdateAsync(s => s.SetProperty(f => f.UpdateDate, DateTime.UtcNow.AddDays(-31)));

        var result = await new InstanceService(db, new AccountService(db, new PasswordService()), new MatPlatform.MatPlatformSettings { AppId = "matfig" }).CleanUpAsync();
        Assert.Equal(1, result.Images);
        Assert.Equal(5, result.Versions);
        Assert.Equal(1, result.Files);
        var left = (await ImageService.ListAsync(db, owner, file.Id))!.Select(i => i.Id).ToHashSet();
        Assert.Contains(used.Id, left);
        Assert.Contains(fresh.Id, left);
        Assert.DoesNotContain(unused.Id, left);
        Assert.Equal(VersionService.KeepAuto, await db.Versions.CountAsync(v => v.FileId == file.Id && v.IsAuto));
        Assert.False(await db.Files.IgnoreQueryFilters().AnyAsync(f => f.Id == gone.Id));
    }

    [DbFact]
    public async Task The_data_of_a_person_holds_their_designs_and_the_erasure_takes_them_along()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, admin) = await PeopleAsync(database);
        var (_, file) = await FileAsync(db, owner);
        await VersionService.CreateAsync(db, owner, file.Id, "Named", "A note");
        await CommentService.AddAsync(db, owner, file.Id, new CommentInput("page-screens", "login", 1, 2, "A remark"));
        await ImageService.UploadAsync(db, owner, file.Id, "Photo", Png);

        var data = new AccountDataService(db);
        var export = JsonNode.Parse(await data.ExportAsync(owner))!;
        var exported = export["projects"]![0]!["files"]![0]!;
        Assert.Equal(file.Name, exported["name"]!.GetValue<string>());
        Assert.Equal(2, exported["document"]!["pages"]!.AsArray().Count);
        Assert.Equal("Named", exported["versions"]![0]!["name"]!.GetValue<string>());
        Assert.Equal("A remark", exported["comments"]![0]!["text"]!.GetValue<string>());
        Assert.Equal("Photo", exported["images"]![0]!["name"]!.GetValue<string>());
        Assert.DoesNotContain(file.Token.ToString(), export.ToJsonString(), StringComparison.OrdinalIgnoreCase);

        await data.EraseAsync(owner);
        Assert.False(await db.Files.IgnoreQueryFilters().AnyAsync());
        Assert.False(await db.Images.AnyAsync());
        Assert.False(await db.Versions.AnyAsync());
        Assert.False(await db.Comments.IgnoreQueryFilters().AnyAsync());
        Assert.True(await db.Users.AnyAsync(u => u.Id == admin));
    }
}
