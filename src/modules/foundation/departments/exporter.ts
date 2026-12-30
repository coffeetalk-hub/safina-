import { crudExporter } from "@/core/export/registry";
import { departments, departmentColumns } from "./service";

export const exporter = crudExporter({ permission: "foundation.department:view", columns: (tf) => departmentColumns(tf), load: (s, p) => departments.all(s, p), sheetAr: "الإدارات", sheetEn: "Departments" });
