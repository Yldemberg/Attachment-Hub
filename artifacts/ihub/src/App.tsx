import { Switch, Route, Router as WouterRouter, Redirect } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider } from "@/lib/auth-context";
import { ProtectedRoute } from "@/components/layout/ProtectedRoute";
import { AppLayout } from "@/components/layout/AppLayout";

import Login from "@/pages/auth/Login";
import Register from "@/pages/auth/Register";
import Dashboard from "@/pages/Dashboard";
import Products from "@/pages/products/Products";
import ProductDetail from "@/pages/products/ProductDetail";
import ProductCreate from "@/pages/products/ProductCreate";
import ProductEdit from "@/pages/products/ProductEdit";
import Orders from "@/pages/orders/Orders";
import OrderDetail from "@/pages/orders/OrderDetail";
import Questions from "@/pages/Questions";
import Notifications from "@/pages/Notifications";
import Integrations from "@/pages/Integrations";
import Profile from "@/pages/Profile";
import GeneralInventory from "@/pages/inventory/GeneralInventory";
import SalesReport from "@/pages/reports/SalesReport";
import ListingsReport from "@/pages/reports/ListingsReport";
import Promotions from "@/pages/promotions/Promotions";
import PromotionDetail from "@/pages/promotions/PromotionDetail";
import CriticalAds from "@/pages/CriticalAds";
import ListingTemplates from "@/pages/templates/ListingTemplates";
import ListingTemplateDetail from "@/pages/templates/ListingTemplateDetail";
import GestaoFull from "@/pages/full/GestaoFull";
import AnunciosFull from "@/pages/full/AnunciosFull";
import GestaoAds from "@/pages/ads/GestaoAds";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
});

function NotFound() {
  return (
    <div className="min-h-screen bg-background flex items-center justify-center">
      <div className="text-center">
        <p className="text-6xl font-bold text-foreground/30 mb-4">404</p>
        <h1 className="text-xl font-semibold text-foreground mb-2">Pagina nao encontrada</h1>
        <p className="text-muted-foreground text-sm">A pagina que voce procura nao existe.</p>
      </div>
    </div>
  );
}

function AppRoutes() {
  return (
    <Switch>
      <Route path="/auth/login" component={Login} />
      <Route path="/auth/register" component={Register} />

      <Route path="/dashboard">
        <ProtectedRoute>
          <AppLayout>
            <Dashboard />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/products/new">
        <ProtectedRoute>
          <AppLayout>
            <ProductCreate />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/products/:id/edit">
        {() => (
          <ProtectedRoute>
            <AppLayout>
              <ProductEdit />
            </AppLayout>
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/products/:id">
        {({ id }: { id: string }) => (
          <ProtectedRoute>
            <AppLayout>
              <ProductDetail />
            </AppLayout>
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/products">
        <ProtectedRoute>
          <AppLayout>
            <Products />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/listing-templates/:id">
        {() => (
          <ProtectedRoute>
            <AppLayout>
              <ListingTemplateDetail />
            </AppLayout>
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/listing-templates">
        <ProtectedRoute>
          <AppLayout>
            <ListingTemplates />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/promotions/:promotionId">
        {() => (
          <ProtectedRoute>
            <AppLayout>
              <PromotionDetail />
            </AppLayout>
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/promotions">
        <ProtectedRoute>
          <AppLayout>
            <Promotions />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/inventory">
        <ProtectedRoute>
          <AppLayout>
            <GeneralInventory />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/full">
        <ProtectedRoute>
          <AppLayout>
            <GestaoFull />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/anuncios-full">
        <ProtectedRoute>
          <AppLayout>
            <AnunciosFull />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/ads">
        <ProtectedRoute>
          <AppLayout>
            <GestaoAds />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/reports/sales">
        <ProtectedRoute>
          <AppLayout>
            <SalesReport />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/reports/listings">
        <ProtectedRoute>
          <AppLayout>
            <ListingsReport />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/orders/:id">
        {() => (
          <ProtectedRoute>
            <AppLayout>
              <OrderDetail />
            </AppLayout>
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/orders">
        <ProtectedRoute>
          <AppLayout>
            <Orders />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/questions">
        <ProtectedRoute>
          <AppLayout>
            <Questions />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/critical-ads">
        <ProtectedRoute>
          <AppLayout>
            <CriticalAds />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/notifications">
        <ProtectedRoute>
          <AppLayout>
            <Notifications />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/integrations">
        <ProtectedRoute>
          <AppLayout>
            <Integrations />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/profile">
        <ProtectedRoute>
          <AppLayout>
            <Profile />
          </AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/">
        <Redirect to="/dashboard" />
      </Route>

      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <AuthProvider>
            <AppRoutes />
          </AuthProvider>
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
