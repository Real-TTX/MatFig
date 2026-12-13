using MatFig.Data;
using MatFig.Services.Plans;
using MatFig.Services.Projects;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Tests;

/// <summary>The business layer of projects on PostgreSQL: owners only, saving with revisions, the journal of the AI, the link.</summary>
public sealed class ProjectTests
{
    private static async Task<(long Owner, long Other)> PeopleAsync(AppDbContext db)
    {
        var owner = new User { Email = "owner@example.com", DisplayName = "Owner", PasswordHash = "x", Role = UserRole.Admin };
        var other = new User { Email = "other@example.com", DisplayName = "Other", PasswordHash = "x" };
        db.Users.AddRange(owner, other);
        await db.SaveChangesAsync();
        return (owner.Id, other.Id);
    }

    [DbFact]
    public async Task A_project_belongs_to_its_owner_only_even_an_administrator_of_the_installation_sees_nothing_else()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, other) = await PeopleAsync(db);
        var created = await ProjectService.CreateAsync(db, other, new ProjectInput("Flat", null, null, 250), PlanTemplates.Flat);
        Assert.True(created.Ok);
        var id = created.Value!.Id;

        Assert.Null(await ProjectService.GetAsync(db, owner, id));
        Assert.Null(await ProjectService.HeaderAsync(db, owner, id));
        Assert.True((await ProjectService.UpdateAsync(db, owner, id, new ProjectInput("Mine", null, null, 250))).NotAllowed);
        Assert.True((await ProjectService.DeleteAsync(db, owner, id)).NotAllowed);
        var floor = await db.Floors.SingleAsync(f => f.ProjectId == id);
        Assert.True((await FloorService.SavePlanAsync(db, owner, floor.Id, PlanContent.Empty, floor.Revision)).NotAllowed);
        Assert.Empty((await ProjectService.ListAsync(db, owner, new ProjectQuery(null, null, "changed", true), 1, 24)).Rows);

        var mine = await ProjectService.ListAsync(db, other, new ProjectQuery("fla", null, "changed", true), 1, 24);
        var row = Assert.Single(mine.Rows);
        Assert.Equal(5, row.Rooms);
        Assert.InRange(row.AreaM2, 70, 80);
    }

    [DbFact]
    public async Task A_save_from_an_old_revision_is_a_conflict_and_writes_nothing()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, _) = await PeopleAsync(db);
        var project = (await ProjectService.CreateAsync(db, owner, new ProjectInput("Room", null, null, 250), PlanTemplates.Room)).Value!;
        var floor = await db.Floors.AsNoTracking().SingleAsync(f => f.ProjectId == project.Id);

        var first = await FloorService.SavePlanAsync(db, owner, floor.Id, """{"walls":[{"id":"w1","a":[0,0],"b":[500,0]}]}""", floor.Revision);
        Assert.True(first.Ok);
        Assert.Equal(floor.Revision + 1, first.Value!.Revision);

        var stale = await FloorService.SavePlanAsync(db, owner, floor.Id, PlanContent.Empty, floor.Revision);
        Assert.True(stale.Conflict);
        Assert.Contains("w1", stale.Value!.Json, StringComparison.Ordinal);
        Assert.Equal(first.Value.Revision, stale.Value.Revision);

        Assert.False((await FloorService.SavePlanAsync(db, owner, floor.Id, "{not json", first.Value.Revision)).Ok);
    }

    [DbFact]
    public async Task The_journal_undoes_the_newest_change_first()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, other) = await PeopleAsync(db);
        var project = (await ProjectService.CreateAsync(db, owner, new ProjectInput("Room", null, null, 250), PlanTemplates.Empty)).Value!;
        var floor = await db.Floors.SingleAsync(f => f.ProjectId == project.Id);

        var before = floor.Content;
        await FloorService.StoreAsync(db, floor, PlanContent.Normalize(PlanTemplates.Build(PlanTemplates.Room)).Json!, CancellationToken.None);
        var first = await JournalService.RecordAsync(db, floor, null, "first", before, owner);
        var middle = floor.Content;
        await FloorService.StoreAsync(db, floor, PlanContent.Normalize(PlanTemplates.Build(PlanTemplates.Flat)).Json!, CancellationToken.None);
        var second = await JournalService.RecordAsync(db, floor, null, "second", middle, owner);

        Assert.False((await JournalService.UndoAsync(db, owner, first.Id)).Ok);          // not the newest
        Assert.True((await JournalService.UndoAsync(db, other, second.Id)).NotAllowed);  // not theirs
        var undone = await JournalService.UndoAsync(db, owner, second.Id);
        Assert.True(undone.Ok);
        Assert.False(undone.Value!.LostLaterChanges);
        Assert.Equal(PlanContent.Summarize(middle).Rooms.Count, PlanContent.Summarize(undone.Value.Plan.Json).Rooms.Count);

        var list = await JournalService.ListAsync(db, owner, floor.Id);
        Assert.Equal([false, true], list.Select(j => j.CanUndo));
        Assert.True((await JournalService.UndoAsync(db, owner, first.Id)).Ok);
    }

    [DbFact]
    public async Task The_link_works_only_while_it_is_on_and_a_new_one_stops_the_old_one()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, _) = await PeopleAsync(db);
        var project = (await ProjectService.CreateAsync(db, owner, new ProjectInput("Flat", "Nice", "Secret street 1", 250), PlanTemplates.Flat)).Value!;
        var token = project.Token;

        Assert.Null(await ProjectService.SharedOverviewAsync(db, token));
        await ProjectService.ShareAsync(db, owner, project.Id, enabled: true, gallery: false);
        var shared = await ProjectService.SharedOverviewAsync(db, token);
        Assert.NotNull(shared);
        Assert.Equal(5, shared!.Rooms);
        Assert.Empty(shared.Renders);

        var renewed = await ProjectService.NewTokenAsync(db, owner, project.Id);
        Assert.Null(await ProjectService.SharedOverviewAsync(db, token));
        Assert.NotNull(await ProjectService.SharedOverviewAsync(db, renewed.Value!.Token));

        await ProjectService.DeleteAsync(db, owner, project.Id);
        Assert.Null(await ProjectService.SharedOverviewAsync(db, renewed.Value.Token));
    }

    [DbFact]
    public async Task A_copy_takes_every_floor_but_not_the_pictures_or_the_link()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var (owner, _) = await PeopleAsync(db);
        var project = (await ProjectService.CreateAsync(db, owner, new ProjectInput("Flat", null, null, 250), PlanTemplates.Flat)).Value!;
        await FloorService.CreateAsync(db, owner, project.Id, new FloorInput("Upstairs", 1, 240, 12, CopyWallsFrom: project.Floors[0].Id));
        await ProjectService.ShareAsync(db, owner, project.Id, true, true);

        var copy = await ProjectService.DuplicateAsync(db, owner, project.Id, "copy");
        Assert.True(copy.Ok);
        var floors = await FloorService.ListAsync(db, owner, copy.Value!.Id);
        Assert.Equal(2, floors.Count);
        Assert.Equal(8, floors[1].Plan.Walls);           // the upper floor took the walls only
        Assert.Empty(floors[1].Plan.Rooms);
        Assert.False(copy.Value.ShareEnabled);
        Assert.NotEqual(project.Token, copy.Value.Token);
    }
}
