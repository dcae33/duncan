# Corporate Budget Tracker

**Stack**: Excel/VBA, Power BI, SQL Server, Python
**Purpose**: Multi-department budget planning and tracking

## Architecture
**Type**: Data pipeline + Reporting
**Components**:
- Data Ingestion: Import from various finance systems
- Validation Engine: Cross-check against rules and historical data
- Allocation Model: Department budget distribution logic
- Reporting Dashboard: Power BI dashboards for executives

**Data Flow**: Source Systems → Python ETL → SQL Server → Power BI Dashboards

## Conventions
**Naming**:
- Sheets: PascalCase with dept prefix (`Finance_BudgetSummary`)
- Columns: snake_case (`budget_amount`, `dept_code`)
- Formulas: Named ranges for reusable logic

**Validation**:
- All amounts in cents (avoid float errors)
- Dates: ISO format (YYYY-MM-DD)
- Cross-reference validation before save

**File Organization**:
- Source data: `/data/raw/`
- Processed: `/data/processed/`
- Reports: `/reports/`
- Scripts: `/scripts/`

## Focus Areas
**Accuracy**:
- Critical: Budget numbers must reconcile exactly
- Maintain complete audit trail for all changes
- Validate against previous year baselines
- Cross-check department totals vs company total

**Compliance**:
- SOX compliance for financial data
- Role-based access (viewer/editor/approver)
- Version control for major changes
- No deletion of historical data

**Usability**:
- Finance team non-technical - simple interfaces required
- Error messages in business terms, not technical
- Tooltips for complex calculations
- Clear workflow for approvals

## Commands
**Data Refresh**: `python scripts/refresh_data.py --source all`
**Validation**: `python scripts/validate_budget.py --year 2024`
**Report Generation**: Open Power BI, click "Refresh All"
**Backup**: Automatic daily backups to network drive

## Gotchas
- Excel dates can shift in CSV exports - always use ISO format internally
- Currency conversion rates cached daily - manual refresh if needed before market close
- Fiscal year: July 1 - June 30 (not calendar year)
- Some legacy data uses different dept codes - mapping table in `/docs/dept_mapping.xlsx`
- Power BI refresh can timeout on full year data - use incremental refresh

## Team Preferences
**Review Requirements**:
- Finance manager approval for any logic changes
- Test with previous year data before deploying
- Document calculation changes in audit log
- Send notification before major changes

**Ask Before**:
- Changing allocation formulas
- Modifying department hierarchies
- Altering reporting periods
- Adding/removing data sources

**Prohibited**:
- Hardcoding department names (use lookup tables)
- Modifying historical data without CFO approval
- Bypassing validation checks
- Sharing files outside approved locations

## Key Formulas
**Budget Allocation**: `(Dept_Headcount / Total_Headcount) * Total_Budget`
**Variance**: `(Actual - Budget) / Budget * 100`
**YoY Growth**: `(Current_Year - Prior_Year) / Prior_Year * 100`

## References
- Finance Policies: \\fileserver\finance\policies\budget-policy.pdf
- Department Codes: \\fileserver\finance\reference\dept_codes.xlsx
- SOX Controls Doc: \\fileserver\compliance\sox-controls.pdf
- Power BI Training: https://company.sharepoint.com/finance/powerbi-training
