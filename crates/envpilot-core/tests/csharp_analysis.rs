mod common;

use common::{rules_for, write};
use envpilot_core::analyze_project;

#[test]
fn csharp_configuration_and_sections_are_reads() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "Booking__ReservationWindow=30\nBooking__Enabled=true\nMenu__Currency=USD\nEmail__SmtpHost=smtp.example.com\nApplyMigrations=false\n",
    );
    write(
        root,
        "Program.cs",
        r#"var builder = WebApplication.CreateBuilder(args);
builder.Services.Configure<BookingOptions>(builder.Configuration.GetSection("Booking"));
var apply = builder.Configuration.GetValue<bool>("ApplyMigrations");
var email = builder.Configuration["Email:SmtpHost"];
var menu = builder.Configuration.GetSection("Menu");
var missing = builder.Configuration["Missing:Key"];
"#,
    );
    let result = analyze_project(root);
    for name in [
        "Booking__ReservationWindow",
        "Booking__Enabled",
        "Menu__Currency",
        "Email__SmtpHost",
        "ApplyMigrations",
    ] {
        let var = result.variables.iter().find(|v| v.name == name).unwrap();
        assert!(var.presence.code, "{name} should be read in code");
        assert!(
            var.reads
                .iter()
                .any(|r| r.source.starts_with("csharp:config")),
            "{name} should carry a C# config read"
        );
    }
    assert!(
        rules_for(&result, "unused-example").is_empty(),
        "{:?}",
        result.findings
    );
    let missing: Vec<&str> = rules_for(&result, "missing-example")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(missing, vec!["Missing__Key"]);
    let apply = result
        .variables
        .iter()
        .find(|v| v.name == "ApplyMigrations")
        .unwrap();
    assert_eq!(
        apply.value_type,
        Some(envpilot_core::model::ValueType::Bool)
    );
    assert_eq!(apply.type_source.as_deref(), Some("code"));
}

#[test]
fn aspnet_configuration_constants_appsettings_framework_and_library_vars() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "Booking__Window=30\nMenu__Currency=USD\nEmail__SmtpHost=smtp.example.com\nConnectionStrings__Postgres=Host=localhost\nASPNETCORE_ENVIRONMENT=Development\nLogging__LogLevel__Default=Information\nMEDIATR_LICENSE_KEY=license-placeholder\n",
    );
    write(
        root,
        "management/management.csproj",
        "<Project><ItemGroup><PackageReference Include=\"MediatR\" Version=\"12.0.0\" /></ItemGroup></Project>",
    );
    write(
        root,
        "management/appsettings.json",
        r#"{"ApplyMigrations": false, "Booking": {"Window": 30}}"#,
    );
    write(
        root,
        "management/BookingOptions.cs",
        "public class BookingOptions { public const string SectionName = \"Booking\"; public int Window { get; set; } }\n",
    );
    write(
        root,
        "management/Program.cs",
        r#"var builder = WebApplication.CreateBuilder(args);
builder.Services.Configure<BookingOptions>(builder.Configuration.GetSection(BookingOptions.SectionName));
var apply = builder.Configuration.GetValue<bool>("ApplyMigrations");
var menu = builder.Configuration.GetSection("Menu");
var email = builder.Configuration["Email:SmtpHost"];
var conn = builder.Configuration.GetConnectionString("Postgres");
"#,
    );
    let result = analyze_project(root);
    let unused: Vec<&str> = rules_for(&result, "unused-example")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert!(unused.is_empty(), "{unused:?}");
    assert!(
        rules_for(&result, "missing-example").is_empty(),
        "{:?}",
        result.findings
    );
    let apply = result
        .variables
        .iter()
        .find(|v| v.name == "ApplyMigrations")
        .unwrap();
    assert!(apply.presence.code);
    assert_eq!(
        apply.value_type,
        Some(envpilot_core::model::ValueType::Bool)
    );
    let window = result
        .variables
        .iter()
        .find(|v| v.name == "Booking__Window")
        .unwrap();
    assert!(window.presence.code);
    assert_eq!(
        window.value_type,
        Some(envpilot_core::model::ValueType::Int)
    );
    let license = result
        .variables
        .iter()
        .find(|v| v.name == "MEDIATR_LICENSE_KEY")
        .unwrap();
    assert!(license.presence.code);
}

#[test]
fn unresolved_csharp_config_sections_suppress_unused() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "UNKNOWN_SECTION_KEY=1\n");
    write(
        root,
        "Program.cs",
        "var s = builder.Configuration.GetSection(GetName());\n",
    );
    let result = analyze_project(root);
    assert!(
        rules_for(&result, "unused-example").is_empty(),
        "{:?}",
        result.findings
    );
}

#[test]
fn csharp_options_classes_and_configuration_key_name_drive_reads() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "Booking__EndpointUrl=\n");
    write(
        root,
        "Options.cs",
        r#"
public class BookingOptions {
    public const string SectionName = "Booking";
    [ConfigurationKeyName("WindowMinutes")]
    public int Window { get; set; }
    [ConfigurationKeyName("EndpointUrl")]
    public string Endpoint { get; set; }
}
"#,
    );
    write(
        root,
        "Program.cs",
        r#"
var builder = WebApplication.CreateBuilder(args);
builder.Services.Configure<BookingOptions>(builder.Configuration.GetSection(BookingOptions.SectionName));
"#,
    );
    let result = analyze_project(root);
    let missing: Vec<&str> = rules_for(&result, "missing-example")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(missing, vec!["Booking__WindowMinutes"]);
    let window = result
        .variables
        .iter()
        .find(|v| v.name == "Booking__WindowMinutes")
        .unwrap();
    assert_eq!(
        window.value_type,
        Some(envpilot_core::model::ValueType::Int)
    );

    write(
        root,
        "appsettings.json",
        r#"{"Booking":{"WindowMinutes":15}}"#,
    );
    let result = analyze_project(root);
    assert!(rules_for(&result, "missing-example").is_empty());
}

#[test]
fn unresolved_csharp_config_reports_info_without_unused_guessing() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "UNKNOWN_SECTION_KEY=1\n");
    write(
        root,
        "Program.cs",
        "var s = builder.Configuration.GetSection(GetName());\n",
    );
    let result = analyze_project(root);
    assert!(rules_for(&result, "unused-example").is_empty());
    let unresolved = rules_for(&result, "unresolved-config");
    assert_eq!(unresolved.len(), 1);
    assert_eq!(unresolved[0].severity, envpilot_core::model::Severity::Info);
    assert_eq!(unresolved[0].file.as_deref(), Some("Program.cs"));
}
