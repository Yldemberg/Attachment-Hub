import { useSearch } from "wouter";
import { CatalogReport } from "@/pages/products/components/CatalogReport";

function accountFromSearch(search: string): string {
  const value = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("account");
  return value?.trim() || "all";
}

export default function ListingsReport() {
  const search = useSearch();
  return (
    <div className="h-full overflow-hidden bg-background">
      <CatalogReport initialAccountId={accountFromSearch(search)} />
    </div>
  );
}
