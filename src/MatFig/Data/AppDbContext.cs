using MatFig.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace MatFig.Data;

/// <summary>
/// The database (PostgreSQL). Tables are PascalCase and singular, the key is always <c>Id</c> (BIGINT), every record has CreateDate, CreateUserId, UpdateDate and UpdateUserId
/// (filled in <see cref="SaveChangesAsync(bool, CancellationToken)"/>), and a record with an <c>UpdateState</c> is deleted softly (0 = deleted, 1 = created, 2 = updated).
/// </summary>
public sealed class AppDbContext(DbContextOptions<AppDbContext> options, CurrentUser? current = null) : DbContext(options)
{
    public DbSet<User> Users => Set<User>();

    public DbSet<UserSession> Sessions => Set<UserSession>();

    public DbSet<Project> Projects => Set<Project>();

    public DbSet<DesignFile> Files => Set<DesignFile>();

    public DbSet<DesignImage> Images => Set<DesignImage>();

    public DbSet<DesignVersion> Versions => Set<DesignVersion>();

    public DbSet<DesignComment> Comments => Set<DesignComment>();

    public DbSet<DesignJournal> Journals => Set<DesignJournal>();

    public DbSet<AiProfile> AiProfiles => Set<AiProfile>();

    public DbSet<AiRun> AiRuns => Set<AiRun>();

    public DbSet<AiRunStep> AiRunSteps => Set<AiRunStep>();

    public DbSet<SystemSetting> SystemSettings => Set<SystemSetting>();

    /// <summary>
    /// The records below a soft-deleted user or file (sessions, images, versions, journal) are never read on their own: every query reaches them through
    /// their owner (<c>Services.Designs.DesignAccess</c>), so the hint of EF Core about required ends with a query filter says nothing here.
    /// </summary>
    protected override void OnConfiguring(DbContextOptionsBuilder optionsBuilder)
        => optionsBuilder.ConfigureWarnings(w => w.Ignore(CoreEventId.PossibleIncorrectRequiredNavigationWithQueryFilterInteractionWarning));

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<User>(e =>
        {
            e.ToTable("User");
            e.HasIndex(x => x.Email).IsUnique();
            e.Property(x => x.Email).HasMaxLength(254);
            e.Property(x => x.DisplayName).HasMaxLength(120);
            e.Property(x => x.TimeZone).HasMaxLength(64);
            e.Property(x => x.Language).HasMaxLength(5);
            e.Property(x => x.Theme).HasMaxLength(10);
            e.Property(x => x.Scheme).HasMaxLength(10);
            e.Property(x => x.ExternalSubject).HasMaxLength(200);
            e.HasIndex(x => x.ExternalSubject).IsUnique().HasFilter("\"ExternalSubject\" IS NOT NULL");
            e.HasQueryFilter(x => x.UpdateState != SoftEntity.Deleted);
        });

        b.Entity<UserSession>(e =>
        {
            e.ToTable("UserSession");
            e.HasIndex(x => x.Token).IsUnique();
            e.HasIndex(x => x.UserId);
            e.HasOne(x => x.User).WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
            e.Property(x => x.UserAgent).HasMaxLength(300);
            e.Property(x => x.IpAddress).HasMaxLength(64);
            e.Property(x => x.IdentitySessionId).HasMaxLength(200);
            e.HasIndex(x => x.IdentitySessionId);
        });

        b.Entity<Project>(e =>
        {
            e.ToTable("Project");
            e.HasIndex(x => new { x.OwnerId, x.UpdateDate });
            e.HasOne(x => x.Owner).WithMany().HasForeignKey(x => x.OwnerId).OnDelete(DeleteBehavior.Cascade);
            e.Property(x => x.Name).HasMaxLength(200);
            e.Property(x => x.Description).HasMaxLength(2000);
            e.Property(x => x.Color).HasMaxLength(7);
            e.HasQueryFilter(x => x.UpdateState != SoftEntity.Deleted);
        });

        b.Entity<DesignFile>(e =>
        {
            e.ToTable("DesignFile");
            e.HasIndex(x => new { x.ProjectId, x.UpdateDate });
            e.HasIndex(x => x.Token).IsUnique();
            e.HasOne(x => x.Project).WithMany(x => x.Files).HasForeignKey(x => x.ProjectId).OnDelete(DeleteBehavior.Cascade);
            e.Property(x => x.Name).HasMaxLength(200);
            e.Property(x => x.Content).HasColumnType("jsonb");
            e.HasQueryFilter(x => x.UpdateState != SoftEntity.Deleted);
        });

        b.Entity<DesignImage>(e =>
        {
            e.ToTable("DesignImage");
            e.HasIndex(x => x.FileId);
            e.HasOne(x => x.File).WithMany().HasForeignKey(x => x.FileId).OnDelete(DeleteBehavior.Cascade);
            e.Property(x => x.Name).HasMaxLength(200);
            e.Property(x => x.ContentType).HasMaxLength(32);
        });

        b.Entity<DesignVersion>(e =>
        {
            e.ToTable("DesignVersion");
            e.HasIndex(x => new { x.FileId, x.IsAuto, x.Id });
            e.HasOne(x => x.File).WithMany().HasForeignKey(x => x.FileId).OnDelete(DeleteBehavior.Cascade);
            e.Property(x => x.Name).HasMaxLength(200);
            e.Property(x => x.Description).HasMaxLength(2000);
            e.Property(x => x.Content).HasColumnType("jsonb");
        });

        b.Entity<DesignComment>(e =>
        {
            e.ToTable("DesignComment");
            e.HasIndex(x => new { x.FileId, x.ParentId });
            e.HasOne(x => x.File).WithMany().HasForeignKey(x => x.FileId).OnDelete(DeleteBehavior.Cascade);
            e.HasOne<DesignComment>().WithMany().HasForeignKey(x => x.ParentId).OnDelete(DeleteBehavior.Cascade);
            e.HasIndex(x => x.AuthorUserId);
            e.Property(x => x.PageId).HasMaxLength(40);
            e.Property(x => x.NodeId).HasMaxLength(40);
            e.Property(x => x.Text).HasMaxLength(5000);
            e.Property(x => x.GuestName).HasMaxLength(80);
            e.Property(x => x.GuestHash).HasMaxLength(64);
            e.HasQueryFilter(x => x.UpdateState != SoftEntity.Deleted);
        });

        b.Entity<DesignJournal>(e =>
        {
            e.ToTable("DesignJournal");
            e.HasIndex(x => new { x.FileId, x.Id });
            e.HasOne(x => x.File).WithMany().HasForeignKey(x => x.FileId).OnDelete(DeleteBehavior.Cascade);
            e.Property(x => x.Label).HasMaxLength(200);
            e.Property(x => x.Before).HasColumnType("jsonb");
            e.Property(x => x.After).HasColumnType("jsonb");
        });

        b.Entity<AiProfile>(e =>
        {
            e.ToTable("AiProfile");
            e.Property(x => x.Name).HasMaxLength(80);
            e.Property(x => x.Preset).HasMaxLength(40);
            e.Property(x => x.BaseUrl).HasMaxLength(300);
            e.Property(x => x.Model).HasMaxLength(120);
            e.Property(x => x.Note).HasMaxLength(500);
            e.HasIndex(x => x.SecretToken).IsUnique();
            e.HasQueryFilter(x => x.UpdateState != SoftEntity.Deleted);
        });

        b.Entity<AiRun>(e =>
        {
            e.ToTable("AiRun");
            e.HasIndex(x => x.StartDate);
            e.HasIndex(x => new { x.UserId, x.StartDate });
            e.HasIndex(x => x.FileId);
            e.Property(x => x.ProfileName).HasMaxLength(80);
            e.Property(x => x.Model).HasMaxLength(120);
            e.Property(x => x.AddressHash).HasMaxLength(64);
            e.Property(x => x.Error).HasMaxLength(2000);
            e.Property(x => x.Prompt).HasMaxLength(4000);
            e.Property(x => x.ResultJson).HasColumnType("jsonb");
            e.Ignore(x => x.TotalTokens);
        });

        b.Entity<AiRunStep>(e =>
        {
            e.ToTable("AiRunStep");
            e.HasIndex(x => new { x.AiRunId, x.Number });
            e.HasOne(x => x.AiRun).WithMany(x => x.Steps).HasForeignKey(x => x.AiRunId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<SystemSetting>(e =>
        {
            e.ToTable("SystemSetting");
            e.Property(x => x.PublicUrl).HasMaxLength(300);
            e.Property(x => x.AiSettings).HasColumnType("jsonb");
        });
    }

    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        Stamp();
        return base.SaveChanges(acceptAllChangesOnSuccess);
    }

    public override Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
    {
        Stamp();
        return base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
    }

    /// <summary>Fills the audit columns, and turns the delete of a soft record into UpdateState 0.</summary>
    private void Stamp()
    {
        var now = DateTime.UtcNow;
        var user = current?.Id;
        foreach (var entry in ChangeTracker.Entries<Entity>().ToList())
        {
            var entity = entry.Entity;
            if (entry.State == EntityState.Deleted && entity is SoftEntity soft)
            {
                entry.State = EntityState.Modified;
                soft.UpdateState = SoftEntity.Deleted;
            }

            switch (entry.State)
            {
                case EntityState.Added:
                    if (entity.CreateDate == default)
                    {
                        entity.CreateDate = now;
                    }

                    entity.CreateUserId ??= user;
                    entity.UpdateDate = now;
                    entity.UpdateUserId = user ?? entity.CreateUserId;
                    break;
                case EntityState.Modified:
                    entity.UpdateDate = now;
                    entity.UpdateUserId = user ?? entity.UpdateUserId;
                    if (entity is SoftEntity { UpdateState: not SoftEntity.Deleted } updated)
                    {
                        updated.UpdateState = SoftEntity.Updated;
                    }

                    break;
            }
        }
    }
}

/// <summary>For <c>dotnet ef migrations add</c>: no database is needed to create a migration.</summary>
public sealed class DesignTimeFactory : IDesignTimeDbContextFactory<AppDbContext>
{
    public AppDbContext CreateDbContext(string[] args)
        => new(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql("Host=localhost;Database=matfig;Username=matfig;Password=matfig").Options);
}
