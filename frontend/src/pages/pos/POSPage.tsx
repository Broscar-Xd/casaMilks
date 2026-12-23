import { useState, useEffect, useCallback, useRef } from 'react';
import { useBranch } from '@/contexts/BranchContext';
import { api } from '@/services/api';
import { formatCurrency, getPaymentMethodLabel, FOCACCIA_EXTRA, getBreadLabel, supportsBreadChoice, getProductKind } from '@/lib/utils';
import toast from 'react-hot-toast';
import { Loader2, Plus, Minus, Trash2, Receipt, ChefHat, ShoppingCart, X, Search, Banknote, CreditCard, Smartphone, Package, Layers, CheckCircle, XCircle, FileText, ChevronRight, ChevronLeft, Pencil } from 'lucide-react';
import type { TableItem, Product, Category, Order, OrderItem, ApiResponse, PaymentMethod, KitchenSend, ComboLine, ComboProduct, Customer, BreadType } from '@/types';
import { hasKitchenPending } from '@/types';

interface ComboSelectionDraft {
  productId: string;
  productName: string;
  extraPrice: number;
  isCustom: boolean;
  breadType: BreadType | null;
  breadEligible: boolean;
}

interface CartComboSelection {
  productId: string;
  productName: string;
  lineLabel: string;
  extraPrice: number;
  isCustom: boolean;
  breadType: BreadType | null;
}

interface CartItem {
  product: Product;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  breadType?: BreadType | null;
  comboSelections?: CartComboSelection[];
  uid: string;
}

const roundMoney = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export default function POSPage() {
  const { currentBranch } = useBranch();

  /** Retorna el texto corto para mostrar en el icono de la mesa */
  const getTableIcon = (name: string) => {
    if (name.includes('VIP')) return 'VIP';
    if (name.includes('Terraza')) return `T.${name.replace(/\D/g, '')}`;
    return name.replace('Mesa ', '');
  };

  const [tables, setTables] = useState<TableItem[]>([]);
  const [loading, setLoading] = useState(true);

  // Modals
  const [selectedTable, setSelectedTable] = useState<TableItem | null>(null);
  const [showOrderModal, setShowOrderModal] = useState(false);
  const [showAddItemsModal, setShowAddItemsModal] = useState(false);
  const [showCloseModal, setShowCloseModal] = useState(false);

  // Order data
  const [currentOrder, setCurrentOrder] = useState<Order | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);

  // Combo selection
  const [showComboModal, setShowComboModal] = useState(false);
  const [comboProduct, setComboProduct] = useState<Product | null>(null);
  const [comboLines, setComboLines] = useState<ComboLine[]>([]);
  const [comboSelections, setComboSelections] = useState<Record<string, ComboSelectionDraft[]>>({});
  const [comboChangeDraft, setComboChangeDraft] = useState<{
    lineId: string;
    productId: string;
    newProductId: string;
    extraPrice: string;
  } | null>(null);
  // Modal de pan/focaccia para sánduche simple
  const [breadProduct, setBreadProduct] = useState<Product | null>(null);
  // Modo edición: se está modificando un combo YA en el pedido
  const [editingComboItem, setEditingComboItem] = useState<OrderItem | null>(null);
  const [editingQty, setEditingQty] = useState(1);
  // Confirmación de eliminación de item de la orden (modal)
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<OrderItem | null>(null);

  // Products and categories for ordering
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);

  // Payment
  const [payments, setPayments] = useState<Array<{ method: PaymentMethod; amount: number; referenceNumber: string; cashReceived: number }>>([]);

  // Cocina pendiente: bloquea el cobro si hay items sin preparar
  const [kitchenPending, setKitchenPending] = useState(false);

  // Invoice modal
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [showInvoiceForm, setShowInvoiceForm] = useState(false);
  const [invoiceOrderRef, setInvoiceOrderRef] = useState<any>(null);
  const [emittingInvoice, setEmittingInvoice] = useState(false);
  const [invoiceResult, setInvoiceResult] = useState<{ claveAcceso?: string; numeroAutorizacion?: string; estado?: string; mensajes?: Array<{ identificador: string; mensaje: string; informacionAdicional?: string }>; emailEnviado?: boolean; emailError?: string } | null>(null);
  const [invoiceData, setInvoiceData] = useState({
    invoiceName: '',
    invoiceDocId: '',
    invoiceEmail: '',
    invoicePhone: '',
    invoiceAddress: 'Latacunga',
  });
  // Sugerencias de clientes guardados (autocompletar facturas)
  const [customerSuggestions, setCustomerSuggestions] = useState<Customer[]>([]);

  /** Detección del tipo de documento: Cédula (10), RUC (13), otro */
  const getDocType = (doc: string) => {
    const clean = doc.replace(/\D/g, '');
    if (clean.length === 10) return 'Cédula';
    if (clean.length === 13) return 'RUC';
    return clean.length > 0 ? 'Pasaporte / Otro' : '';
  };

  /** Busca clientes guardados al escribir el documento y autocompleta si hay match exacto */
  const handleDocIdChange = async (docId: string) => {
    const clean = docId.replace(/\D/g, '').slice(0, 13);
    setInvoiceData((d) => ({ ...d, invoiceDocId: clean }));
    if (!currentBranch || clean.length < 6) {
      setCustomerSuggestions([]);
      return;
    }
    try {
      const res = await api.get<ApiResponse<Customer[]>>(`/customers?branchId=${currentBranch.id}&search=${clean}`);
      if (res.success && res.data) {
        setCustomerSuggestions(res.data);
        const exact = res.data.find((c) => c.docId === clean);
        if (exact) {
          setInvoiceData((d) => ({
            ...d,
            invoiceDocId: clean,
            invoiceName: exact.name,
            invoiceEmail: exact.email || '',
            invoicePhone: exact.phone || '',
            invoiceAddress: exact.address || 'Latacunga',
          }));
          setCustomerSuggestions([]);
        }
      }
    } catch {
      /* silencioso */
    }
  };

  /** Aplica un cliente sugerido al formulario */
  const applyCustomer = (c: Customer) => {
    setInvoiceData((d) => ({
      ...d,
      invoiceDocId: c.docId,
      invoiceName: c.name,
      invoiceEmail: c.email || '',
      invoicePhone: c.phone || '',
      invoiceAddress: c.address || 'Latacunga',
    }));
    setCustomerSuggestions([]);
  };

  /** Guarda el cliente para futuras facturas (upsert por docId) */
  const saveCustomer = async () => {
    if (!currentBranch || !invoiceData.invoiceDocId.trim() || !invoiceData.invoiceName.trim()) return;
    try {
      await api.post('/customers', {
        branchId: currentBranch.id,
        docId: invoiceData.invoiceDocId.trim(),
        name: invoiceData.invoiceName.trim(),
        email: invoiceData.invoiceEmail.trim(),
        phone: invoiceData.invoicePhone.trim(),
        address: invoiceData.invoiceAddress.trim(),
      });
    } catch {
      /* silencioso: guardar cliente es opcional */
    }
  };

  // Takeout orders
  const [takeoutOrders, setTakeoutOrders] = useState<Order[]>([]);
  const [showTakeoutModal, setShowTakeoutModal] = useState(false);
  const [isTakeout, setIsTakeout] = useState(false);
  const [customerNameInput, setCustomerNameInput] = useState('');
  const [notesInput, setNotesInput] = useState('');

  // Evita peticiones solapadas: si una consulta tarda más que el intervalo,
  // no se lanza otra encima (así no se acumulan en el servidor)
  const pollingRef = useRef(false);

  const fetchTables = useCallback(async () => {
    if (!currentBranch) return;
    try {
      const res = await api.get<ApiResponse<TableItem[]>>(`/tables?branchId=${currentBranch.id}`);
      if (res.success && res.data) setTables(res.data);
    } catch { /* silent */ }
    finally { setLoading(false); }
  }, [currentBranch]);

  const fetchTakeoutOrders = useCallback(async () => {
    if (!currentBranch) return;
    try {
      // El filtro se aplica en el servidor: solo pedidos para llevar sin cerrar
      const res = await api.get<ApiResponse<Order[]>>(`/orders?branchId=${currentBranch.id}&takeoutOpen=true`);
      if (res.success && res.data) {
        setTakeoutOrders(res.data.filter(o => !o.tableId && o.status !== 'CLOSED'));
      }
    } catch { /* silent */ }
  }, [currentBranch]);

  useEffect(() => { fetchTables(); fetchTakeoutOrders(); }, [fetchTables, fetchTakeoutOrders]);

  // Polling cada 5 segundos (pausado con la pestaña oculta y sin solaparse)
  useEffect(() => {
    if (!currentBranch) return;
    const interval = setInterval(async () => {
      if (document.hidden || pollingRef.current) return;
      pollingRef.current = true;
      try {
        await Promise.all([fetchTables(), fetchTakeoutOrders()]);
      } finally {
        pollingRef.current = false;
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [fetchTables, fetchTakeoutOrders, currentBranch]);

  const fetchProducts = async (): Promise<Product[]> => {
    if (!currentBranch) return [];
    try {
      const [pRes, cRes] = await Promise.all([
        api.get<ApiResponse<Product[]>>(`/products?branchId=${currentBranch.id}`),
        api.get<ApiResponse<Category[]>>('/categories'),
      ]);
      if (pRes.success && pRes.data) setProducts(pRes.data);
      if (cRes.success && cRes.data) setCategories(cRes.data);
      return pRes.data || [];
    } catch { return []; }
  };

  /** Productos filtrados localmente por categoría (sin llamada API) */
  const filteredProducts = products.filter(
    (p) => (!selectedCategory || p.categoryId === selectedCategory) && p.name.toLowerCase().includes(search.toLowerCase())
  );

  const openTableForOrder = (table: TableItem) => {
    setSelectedTable(table);
    setIsTakeout(false);
    setCustomerNameInput('');
    setNotesInput('');
    setCart([]);
    setSearch('');
    setSelectedCategory(null);
    fetchProducts();
    setShowOrderModal(true);
  };

  const openTakeoutModal = () => {
    setSelectedTable(null);
    setIsTakeout(true);
    setCustomerNameInput('');
    setNotesInput('');
    setCart([]);
    setSearch('');
    setSelectedCategory(null);
    fetchProducts();
    setShowOrderModal(true);
  };

  const openExistingTable = async (table: TableItem) => {
    setSelectedTable(table);
    setCart([]);
    setSearch('');
    setSelectedCategory(null);
    fetchProducts();
    try {
      const res = await api.get<ApiResponse<Order>>(`/orders/table/${table.id}`);
      if (res.success && res.data) setCurrentOrder(res.data);
      else setCurrentOrder(null);
    } catch { setCurrentOrder(null); }
    setShowAddItemsModal(true);
  };

  const openCloseTable = async (table: TableItem) => {
    setSelectedTable(table);
    try {
      const res = await api.get<ApiResponse<Order>>(`/orders/table/${table.id}`);
      if (res.success && res.data) {
        setCurrentOrder(res.data);
        setPayments([]);
        setKitchenPending(hasKitchenPending(res.data));
      }
    } catch { /* silent */ }
    setShowCloseModal(true);
  };

  // Mientras el modal de cierre esté abierto, refresca el estado de cocina
  // cada 4s para desbloquear el cobro cuando la cocina marque todo como listo.
  // IMPORTANTE: solo actualiza kitchenPending; NO sobrescribe currentOrder,
  // porque una respuesta vieja del polling podría "revivir" un item que el
  // usuario acaba de eliminar (carrera de condiciones).
  const closePollRef = useRef(false);
  useEffect(() => {
    if (!showCloseModal || !currentOrder?.tableId) return;
    const interval = setInterval(async () => {
      if (document.hidden || closePollRef.current) return;
      closePollRef.current = true;
      try {
        const res = await api.get<ApiResponse<Order>>(`/orders/table/${currentOrder.tableId}`);
        if (res.success && res.data) {
          setKitchenPending(hasKitchenPending(res.data));
        }
      } catch { /* silent */ }
      finally { closePollRef.current = false; }
    }, 4000);
    return () => clearInterval(interval);
  }, [showCloseModal, currentOrder?.id, currentOrder?.tableId]);

  /** Recarga la orden actual (tras editar/eliminar items). */
  const refreshCurrentOrder = useCallback(async (orderId: string) => {
    try {
      const res = await api.get<ApiResponse<Order>>(`/orders/${orderId}`);
      if (res.success && res.data) {
        setCurrentOrder(res.data);
        setKitchenPending(hasKitchenPending(res.data));
      }
    } catch { /* silent */ }
  }, []);

  const selectionExtra = (sel: { extraPrice?: number | null; breadType?: BreadType | null }): number =>
    roundMoney(Number(sel.extraPrice || 0) + (sel.breadType === 'FOCACCIA' ? FOCACCIA_EXTRA : 0));

  const comboUnitPrice = (product: Product, selections: Array<{ extraPrice?: number | null; breadType?: BreadType | null }>) =>
    roundMoney(Number(product.price) + selections.reduce((sum, sel) => sum + selectionExtra(sel), 0));

  const closeComboModal = () => {
    setShowComboModal(false);
    setComboProduct(null);
    setEditingComboItem(null);
    setComboChangeDraft(null);
  };

  const openComboSelector = async (product: Product, editingItem?: OrderItem) => {
    setComboProduct(product);
    setEditingComboItem(editingItem || null);
    setEditingQty(editingItem?.quantity || 1);
    setComboChangeDraft(null);
    try {
      const categoryId = product.categoryId;
      const [res, catalog] = await Promise.all([
        api.get<ApiResponse<ComboLine[]>>(`/categories/${categoryId}/combos`),
        products.length === 0 ? fetchProducts() : Promise.resolve(products),
      ]);
      if (res.success && res.data) {
        setComboLines(res.data);
        // Init selections (las existentes si es edición, incluyendo cambios/pan/adicional)
        const init: Record<string, ComboSelectionDraft[]> = {};
        res.data.forEach(line => {
          const existing = editingItem?.comboItems?.filter(c => c.lineLabel === line.label) || [];
          init[line.id] = existing.map(c => {
            const optionProduct = line.comboLineProducts?.find(clp => clp.productId === c.productId)?.product;
            const catalogProduct = catalog.find(p => p.id === c.productId);
            const breadEligible = Boolean(c.breadType) || supportsBreadChoice(optionProduct || catalogProduct || { name: c.productName });
            return {
              productId: c.productId,
              productName: c.productName,
              extraPrice: Number(c.extraPrice || 0),
              isCustom: Boolean(c.isCustom),
              breadType: (c.breadType as BreadType | null) ?? null,
              breadEligible,
            };
          });
        });
        setComboSelections(init);
        setShowComboModal(true);
      }
    } catch {
      toast.error('Error al cargar opciones del combo');
    }
  };

  const addProductToCart = (product: Product, breadType: BreadType | null = null) => {
    const unitPrice = roundMoney(Number(product.price) + (breadType === 'FOCACCIA' ? FOCACCIA_EXTRA : 0));
    setCart(prev => {
      const existing = prev.find(item =>
        item.product.id === product.id &&
        (item.breadType || null) === (breadType || null) &&
        !item.comboSelections
      );
      if (existing) {
        return prev.map(item =>
          item.uid === existing.uid
            ? { ...item, quantity: item.quantity + 1, subtotal: roundMoney((item.quantity + 1) * item.unitPrice) }
            : item
        );
      }
      return [...prev, { product, quantity: 1, unitPrice, subtotal: unitPrice, breadType, uid: crypto.randomUUID() }];
    });
  };

  const addToCart = (product: Product) => {
    // If product category is combo, open combo selector instead
    if (product.category?.isCombo) {
      openComboSelector(product);
      return;
    }
    // La elección Pan / Focaccia está siempre activa (sin configuración del admin)
    if (supportsBreadChoice(product)) {
      setBreadProduct(product);
      return;
    }
    addProductToCart(product, null);
  };

  /** Valida que las selecciones cumplan min/max de cada línea del combo. */
  const validateComboSelections = (): boolean => {
    for (const line of comboLines) {
      const selected = comboSelections[line.id] || [];
      if (line.required && selected.length < line.minSelect) {
        toast.error(`Selecciona al menos ${line.minSelect} opción en "${line.label}"`);
        return false;
      }
      if (selected.length > line.maxSelect) {
        toast.error(`Máximo ${line.maxSelect} opciones en "${line.label}"`);
        return false;
      }
    }
    return true;
  };

  /** Convierte las selecciones del modal en la lista que viaja al backend. */
  const buildComboSelections = (): CartComboSelection[] => {
    const selections: CartComboSelection[] = [];
    for (const line of comboLines) {
      for (const sel of comboSelections[line.id] || []) {
        selections.push({
          productId: sel.productId,
          productName: sel.productName,
          lineLabel: line.label,
          extraPrice: roundMoney(Number(sel.extraPrice || 0)),
          isCustom: sel.isCustom,
          breadType: sel.breadType,
        });
      }
    }
    return selections;
  };

  const addComboToCart = () => {
    if (!comboProduct) return;
    // Validate selections
    if (!validateComboSelections()) return;
    const selections = buildComboSelections();
    const unitPrice = comboUnitPrice(comboProduct, selections);
    setCart(prev => [
      // Cada combo agregado es un item SEPARADO (uid único): dos desayunos
      // pueden tener selecciones diferentes, no deben agruparse.
      ...prev,
      { product: comboProduct, quantity: 1, unitPrice, subtotal: unitPrice, breadType: null, comboSelections: selections, uid: crypto.randomUUID() },
    ]);
    closeComboModal();
    toast.success(`${comboProduct.name} agregado con opciones`);
  };

  /** Confirma el modal de combo: guarda edición (PATCH) o agrega al carrito. */
  const confirmComboAction = async () => {
    if (editingComboItem) {
      if (!comboProduct) return;
      if (!validateComboSelections()) return;
      const selections = buildComboSelections();
      if (!currentOrder) return;
      if (isSubmittingRef.current || submitting) return;
      isSubmittingRef.current = true;
      setSubmitting(true);
      try {
        const res = await api.patch<ApiResponse<Order>>(`/orders/${currentOrder.id}/items/${editingComboItem.id}`, {
          quantity: editingQty,
          comboSelections: selections,
        });
        if (res.success && res.data) {
          toast.success('Combo actualizado');
          closeComboModal();
          setCurrentOrder(res.data);
          setKitchenPending(hasKitchenPending(res.data));
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Error al actualizar');
      } finally {
        setSubmitting(false);
        isSubmittingRef.current = false;
      }
      return;
    }
    addComboToCart();
  };

  /** Cambia la cantidad de un item YA en la orden (desde POS). */
  const changeOrderItemQty = async (item: OrderItem, delta: number) => {
    if (!currentOrder) return;
    const qty = Math.max(1, item.quantity + delta);
    if (qty === item.quantity) return;
    setSubmitting(true);
    try {
      const res = await api.patch<ApiResponse<Order>>(`/orders/${currentOrder.id}/items/${item.id}`, { quantity: qty });
      if (res.success && res.data) {
        toast.success('Cantidad actualizada');
        setCurrentOrder(res.data);
        setKitchenPending(hasKitchenPending(res.data));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al actualizar');
    } finally { setSubmitting(false); }
  };

  /** Abre el modal de confirmación para eliminar un item de la orden. */
  const askDeleteOrderItem = (item: OrderItem) => setConfirmDeleteItem(item);

  /** Ejecuta la eliminación confirmada en el modal. */
  const confirmDeleteOrderItem = async () => {
    if (!currentOrder || !confirmDeleteItem) return;
    const orderId = currentOrder.id;
    const itemId = confirmDeleteItem.id;
    const itemName = confirmDeleteItem.product?.name || 'Producto';
    setConfirmDeleteItem(null);
    setSubmitting(true);
    try {
      const res = await api.delete<ApiResponse<Order | null>>(`/orders/${orderId}/items/${itemId}`);
      if (res.success) {
        if (!res.data) {
          // La orden quedó vacía y fue eliminada: cerrar modales y refrescar
          toast.success('Pedido eliminado — la mesa quedó libre');
          setCurrentOrder(null);
          setShowCloseModal(false);
          setShowAddItemsModal(false);
          setSelectedTable(null);
          fetchTables();
          fetchTakeoutOrders();
        } else {
          toast.success(`"${itemName}" eliminado`);
          setCurrentOrder(res.data);
          setKitchenPending(hasKitchenPending(res.data));
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al eliminar');
    } finally { setSubmitting(false); }
  };

  const toggleComboSelection = (lineId: string, option: ComboProduct, maxSelect: number) => {
    setComboSelections(prev => {
      const current = prev[lineId] || [];
      const exists = current.some(sel => sel.productId === option.id);
      if (exists) {
        return { ...prev, [lineId]: current.filter(sel => sel.productId !== option.id) };
      }
      if (current.length >= maxSelect) {
        toast.error(`Máximo ${maxSelect} selecciones`);
        return prev;
      }
      const breadEligible = supportsBreadChoice(option);
      return {
        ...prev,
        [lineId]: [
          ...current,
          {
            productId: option.id,
            productName: option.name,
            extraPrice: 0,
            isCustom: false,
            breadType: breadEligible ? 'PAN' : null,
            breadEligible,
          },
        ],
      };
    });
  };

  const removeComboSelection = (lineId: string, productId: string) => {
    setComboSelections(prev => ({
      ...prev,
      [lineId]: (prev[lineId] || []).filter(sel => sel.productId !== productId),
    }));
    setComboChangeDraft(prev => prev && prev.lineId === lineId && prev.productId === productId ? null : prev);
  };

  const setComboSelectionBread = (lineId: string, productId: string, breadType: BreadType) => {
    setComboSelections(prev => ({
      ...prev,
      [lineId]: (prev[lineId] || []).map(sel =>
        sel.productId === productId ? { ...sel, breadType } : sel
      ),
    }));
  };

  const getComboSelectionProduct = (line: ComboLine, sel: { productId: string; productName?: string }) => {
    return products.find(p => p.id === sel.productId)
      || line.comboLineProducts?.find(clp => clp.productId === sel.productId)?.product;
  };

  const getComboChangeCandidates = (line: ComboLine, sel: ComboSelectionDraft): Product[] => {
    const selectedProduct = getComboSelectionProduct(line, sel);
    const kind = getProductKind(selectedProduct || { name: sel.productName });
    const selectedIds = new Set((comboSelections[line.id] || []).map(s => s.productId));
    let candidates = simpleProducts.filter(p => !selectedIds.has(p.id));
    if (kind === 'sandwich' || kind === 'beverage') {
      candidates = candidates.filter(p => getProductKind(p) === kind);
    } else if (selectedProduct?.categoryId) {
      candidates = candidates.filter(p => p.categoryId === selectedProduct.categoryId);
    }
    return candidates;
  };

  const openComboChange = (line: ComboLine, sel: ComboSelectionDraft) => {
    setComboChangeDraft({ lineId: line.id, productId: sel.productId, newProductId: '', extraPrice: '0' });
  };

  const confirmComboChange = (line: ComboLine) => {
    const draft = comboChangeDraft;
    if (!draft) return;
    if (!draft.newProductId) {
      toast.error('Selecciona el producto de reemplazo');
      return;
    }
    const replacement = products.find(p => p.id === draft.newProductId);
    if (!replacement) {
      toast.error('Producto no encontrado');
      return;
    }
    if (replacement.category?.isCombo) {
      toast.error('Selecciona un producto simple, no un combo');
      return;
    }
    const parsedExtra = draft.extraPrice.trim() === '' ? 0 : Number(draft.extraPrice.replace(',', '.'));
    if (!Number.isFinite(parsedExtra) || parsedExtra < 0) {
      toast.error('Ingresa un valor adicional válido (mayor o igual a 0)');
      return;
    }
    const current = comboSelections[line.id] || [];
    const target = current.find(sel => sel.productId === draft.productId);
    if (!target) {
      setComboChangeDraft(null);
      return;
    }
    const targetProduct = getComboSelectionProduct(line, target);
    const targetKind = getProductKind(targetProduct || { name: target.productName });
    const replacementKind = getProductKind(replacement);
    if ((targetKind === 'sandwich' || targetKind === 'beverage') && replacementKind !== targetKind) {
      toast.error(`Solo puedes cambiar por ${targetKind === 'sandwich' ? 'sánduches' : 'bebidas'}`);
      return;
    }
    if (current.some(sel => sel.productId !== draft.productId && sel.productId === replacement.id)) {
      toast.error('Ese producto ya está seleccionado en esta opción del combo');
      return;
    }
    const breadEligible = supportsBreadChoice(replacement);
    const extraPrice = roundMoney(parsedExtra);
    setComboSelections(prev => ({
      ...prev,
      [line.id]: (prev[line.id] || []).map(sel =>
        sel.productId === draft.productId
          ? {
              productId: replacement.id,
              productName: replacement.name,
              extraPrice,
              isCustom: true,
              breadType: breadEligible ? (sel.breadType || 'PAN') : null,
              breadEligible,
            }
          : sel
      ),
    }));
    setComboChangeDraft(null);
    toast.success('Cambio aplicado');
  };

  const updateQty = (uid: string, delta: number) => {
    setCart(prev =>
      prev.map(item =>
        item.uid === uid
          ? {
              ...item,
              quantity: Math.max(1, item.quantity + delta),
              subtotal: roundMoney(Math.max(1, item.quantity + delta) * item.unitPrice),
            }
          : item
      ).filter(item => item.quantity > 0)
    );
  };

  const removeFromCart = (uid: string) => {
    setCart(prev => prev.filter(item => item.uid !== uid));
  };

  const totalCart = cart.reduce((s, i) => s + i.subtotal, 0);

  const renderCartItemInfo = (item: CartItem) => (
    <>
      <p className="font-medium text-cocoa-800 break-words">
        {item.product.name}
        {item.breadType && (
          <span className="ml-1 inline-flex items-center rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-semibold text-amber-800">
            {getBreadLabel(item.breadType)}{item.breadType === 'FOCACCIA' ? ` +$${FOCACCIA_EXTRA.toFixed(2)}` : ''}
          </span>
        )}
      </p>
      {item.comboSelections && item.comboSelections.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-0.5">
          {item.comboSelections.map((sel, si) => (
            <span key={si} className="inline-flex items-center gap-0.5 rounded-full bg-cocoa-50 px-1.5 py-0.5 text-[9px] text-cocoa-600">
              {sel.isCustom && <span className="font-bold text-amber-700">Cambio:</span>}
              {sel.productName}
              {sel.breadType && <span className="font-semibold text-amber-700">({getBreadLabel(sel.breadType)})</span>}
              {Number(sel.extraPrice || 0) > 0 && <span className="font-bold text-emerald-700">+${Number(sel.extraPrice).toFixed(2)}</span>}
              {item.quantity > 1 && <span className="font-bold text-cocoa-800"> x{item.quantity}</span>}
            </span>
          ))}
        </div>
      )}
    </>
  );

  const renderOrderItemInfo = (item: OrderItem) => (
    <div className="min-w-0 flex-1">
      <span className="text-cocoa-700">
        {item.product?.name} <span className="text-cocoa-300">x{item.quantity}</span>
      </span>
      {item.breadType && (
        <span className="ml-1 inline-flex items-center rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-semibold text-amber-800">
          {getBreadLabel(item.breadType)}{item.breadType === 'FOCACCIA' ? ` +$${FOCACCIA_EXTRA.toFixed(2)}` : ''}
        </span>
      )}
      {item.comboItems && item.comboItems.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-1">
          {item.comboItems.map((c) => (
            <span key={c.id} className="inline-flex items-center gap-0.5 rounded-full bg-cocoa-50 px-1.5 py-0.5 text-[10px] text-cocoa-600">
              {c.isCustom && <span className="font-bold text-amber-700">Cambio:</span>}
              {c.productName}
              {c.breadType && <span className="font-semibold text-amber-700">({getBreadLabel(c.breadType)})</span>}
              {Number(c.extraPrice || 0) > 0 && <span className="font-bold text-emerald-700">+${Number(c.extraPrice).toFixed(2)}</span>}
              {c.quantity > 1 && <span className="font-bold text-cocoa-800"> x{c.quantity}</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  );

  const buildOrderItemsPayload = () => cart.map(i => ({
    productId: i.product.id,
    quantity: i.quantity,
    unitPrice: i.unitPrice,
    subtotal: i.subtotal,
    breadType: i.breadType ?? null,
    comboSelections: i.comboSelections,
  }));

  const submitOrder = async () => {
    if (isSubmittingRef.current || submitting) return;
    if ((!selectedTable && !isTakeout) || cart.length === 0 || !currentBranch) return;
    if (isTakeout && !customerNameInput.trim()) {
      toast.error('Nombre del cliente requerido');
      return;
    }
    isSubmittingRef.current = true;
    setSubmitting(true);
    try {
      if (isTakeout) {
        const res = await api.post<ApiResponse<Order>>('/orders/takeout', {
          branchId: currentBranch.id,
          customerName: customerNameInput.trim(),
          notes: notesInput.trim() || undefined,
          items: buildOrderItemsPayload(),
        });
        if (res.success) {
          toast.success('Pedido para llevar enviado a cocina');
          setShowOrderModal(false);
          setCart([]);
          fetchTables();
          fetchTakeoutOrders();
        }
      } else {
        const res = await api.post<ApiResponse<Order>>('/orders', {
          tableId: selectedTable!.id,
          branchId: currentBranch.id,
          notes: notesInput.trim() || undefined,
          items: buildOrderItemsPayload(),
        });
        if (res.success) {
          toast.success('Pedido enviado a cocina');
          setShowOrderModal(false);
          setCart([]);
          fetchTables();
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al crear pedido');
    } finally {
      setSubmitting(false);
      isSubmittingRef.current = false;
    }
  };

  const submitAddItems = async () => {
    if (isSubmittingRef.current || submitting) return;
    if (!currentOrder || cart.length === 0) return;
    isSubmittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await api.post<ApiResponse<Order>>(`/orders/${currentOrder.id}/items`, {
        items: buildOrderItemsPayload(),
      });
      if (res.success) {
        toast.success('Productos agregados y enviados a cocina');
        setShowAddItemsModal(false);
        setCart([]);
        fetchTables();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al agregar productos');
    } finally {
      setSubmitting(false);
      isSubmittingRef.current = false;
    }
  };

  const submitClose = async () => {
    if (isSubmittingRef.current || submitting) return;
    if (!currentOrder) return;
    const paymentTotal = payments.reduce((s, p) => s + Number(p.amount || 0), 0);
    if (Math.abs(paymentTotal - Number(currentOrder.total)) > 0.01) {
      toast.error('El total de los pagos debe coincidir con el total');
      return;
    }
    for (const p of payments) {
      if (p.method !== 'CASH' && !p.referenceNumber) {
        toast.error(`N° de comprobante requerido para ${getPaymentMethodLabel(p.method)}`);
        return;
      }
    }
    isSubmittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await api.post<ApiResponse<Order>>(`/orders/${currentOrder.id}/close`, {
        payments: payments.map(p => ({
          method: p.method, amount: Number(p.amount),
          referenceNumber: p.method !== 'CASH' ? p.referenceNumber : undefined,
          cashReceived: p.method === 'CASH' ? p.cashReceived || 0 : undefined,
          cashChange: p.method === 'CASH' ? Math.max(0, (p.cashReceived || 0) - p.amount) : undefined,
        })),
      });
      if (res.success) {
        toast.success('Venta cerrada exitosamente');
        setShowCloseModal(false);
        setCurrentOrder(null);
        fetchTables();
        fetchTakeoutOrders();
        if (res.data) {
          // Store the closed order data for printing/invoice
          const closedOrder = res.data;
          // Ask if they want invoice
          setShowInvoiceForm(false);
          setInvoiceResult(null);
          setShowInvoiceModal(true);
          // Store reference for printing later
          setInvoiceOrderRef(closedOrder);
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al cerrar venta');
    } finally {
      setSubmitting(false);
      isSubmittingRef.current = false;
    }
  };

  const printReceipt = (order: any) => {
    const w = window.open('', '_blank');
    if (!w) return;
    const itemsHtml = order.items.map((item: any) => {
      const breadText = item.breadType ? ` (${getBreadLabel(item.breadType)})` : '';
      const comboHtml = (item.comboItems && item.comboItems.length > 0)
        ? item.comboItems.map((c: any) => {
          const cBread = c.breadType ? ` (${getBreadLabel(c.breadType)})` : '';
          const extra = Number(c.extraPrice || 0);
          const extraText = extra > 0 ? ` +$${extra.toFixed(2)}` : '';
          const detail = `${c.isCustom ? 'Cambio: ' : ''}${c.productName}${cBread}${extraText}`;
          return `
          <tr><td style="text-align:left;padding-left:8px;font-size:10px">- ${detail}${c.quantity > 1 ? ` x${c.quantity}` : ''}</td>
          <td style="text-align:center;font-size:10px"></td>
          <td style="text-align:right;font-size:10px"></td>
          <td style="text-align:right;font-size:10px"></td></tr>`;
        }).join('')
        : '';
      return `
      <tr><td style="text-align:left">${item.product?.name || 'Producto'}${breadText}</td>
      <td style="text-align:center">${item.quantity}</td>
      <td style="text-align:right">$${Number(item.unitPrice).toFixed(2)}</td>
      <td style="text-align:right">$${Number(item.subtotal).toFixed(2)}</td></tr>
      ${comboHtml}`;
    }).join('');
    const payHtml = (order.payments || []).map((p: any) =>
      `<tr><td style="text-align:left">${getPaymentMethodLabel(p.method)}</td><td style="text-align:right">$${Number(p.amount).toFixed(2)}</td></tr>`
    ).join('');
    const hasInvoice = order.invoiceName || order.invoiceDocId;
    const invoiceBlock = hasInvoice ? `
      <div class="invoice-data">
        <p><strong>Cliente:</strong> ${order.invoiceName || ''}</p>
        <p><strong>Cédula:</strong> ${order.invoiceDocId || ''}</p>
        ${order.invoiceEmail ? `<p><strong>Email:</strong> ${order.invoiceEmail}</p>` : ''}
        ${order.invoicePhone ? `<p><strong>Teléfono:</strong> ${order.invoicePhone}</p>` : ''}
        <p><strong>Dirección:</strong> ${order.invoiceAddress || 'Latacunga'}</p>
      </div>` : '';
    w.document.write(`
      <html><head><title>Nota de Venta - Casa Milks</title>
      <style>body{font-family:'Courier New',monospace;font-size:12px;width:80mm;margin:0 auto;padding:10px}
      .header{text-align:center;border-bottom:1px dashed #000;padding-bottom:8px;margin-bottom:10px}
      .header p{margin:1px 0;font-size:11px}
      .invoice-data{border-bottom:1px dashed #000;padding-bottom:8px;margin-bottom:10px;font-size:11px}
      .invoice-data p{margin:1px 0}
      table{width:100%;border-collapse:collapse}th,td{padding:4px 2px}
      th{border-bottom:1px solid #000}.totals{margin-top:10px;border-top:1px dashed #000;padding-top:8px}
      .footer{text-align:center;margin-top:10px;font-size:10px}
      </style></head><body>
      <div class="header">
      <p><strong>NOTA DE VENTA</strong></p>
      <p>Casa Milks</p>
      <p>Mesa: ${order.table?.name || 'Para llevar'}</p>
      ${order.customerName ? `<p>Cliente: ${order.customerName}</p>` : ''}
      <p>${new Date(order.createdAt).toLocaleString('es-EC')}</p></div>
      ${invoiceBlock}
      <table><thead><tr><th>Producto</th><th>Cant</th><th>P.U.</th><th>Subtotal</th></tr></thead>
      <tbody>${itemsHtml}</tbody></table>
      <div class="totals"><table><tr><td><strong>TOTAL</strong></td><td style="text-align:right"><strong>$${Number(order.total).toFixed(2)}</strong></td></tr></table>
      ${payHtml ? `<table style="margin-top:5px"><tr><th colspan="2">Formas de Pago</th></tr>${payHtml}</table>` : ''}</div>
      <div class="footer"><p>¡Gracias por tu visita!</p></div>
      <script>window.print();window.close();</script></body></html>`);
    w.document.close();
  };

  const paymentTotal = payments.reduce((s, p) => s + Number(p.amount || 0), 0);
  const simpleProducts = products.filter(p => !p.category?.isCombo);
  if (!currentBranch) return <div className="flex h-64 items-center justify-center"><p className="text-cocoa-300">Selecciona un local</p></div>;
  if (loading) return <div className="flex h-64 items-center justify-center"><Loader2 size={32} className="animate-spin text-cocoa-500" /></div>;

  return (
    <div className="flex-1 flex flex-col">
      {/* Header con CTA */}
      <div className="mb-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="page-header mb-0">
          <h1 className="page-title">Mapa de Mesas</h1>
          <p className="page-subtitle">{currentBranch.name} — {tables.length} mesas</p>
        </div>
        <button onClick={openTakeoutModal} className="btn-primary self-start sm:self-auto">
          <Package size={18} /> Pedido para llevar
        </button>
      </div>

      {/* Leyenda de estados */}
      <div className="mb-4 flex items-center gap-2 flex-wrap">
        <StatusLegend color="bg-emerald-400" label="Libre" />
        <StatusLegend color="bg-amber-400" label="Ocupada" />
        <StatusLegend color="bg-red-400" label="Por cobrar" />
      </div>

      {/* Grid de mesas */}
      <div className="flex-1 overflow-y-auto min-h-0">
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
          {tables.map((table) => {
            return (
              <div key={table.id}>
                {table.status === 'FREE' && (
                  <button
                    onClick={() => openTableForOrder(table)}
                    className="group relative w-full overflow-hidden rounded-2xl border-2 border-emerald-200/70 bg-white p-5 flex flex-col items-center gap-2 shadow-sm shadow-cocoa-900/5 transition-all duration-200 hover:border-emerald-400 hover:shadow-lg hover:shadow-emerald-500/10 hover:-translate-y-1 active:scale-[0.97] cursor-pointer"
                  >
                    {/* Barra de estado superior */}
                    <span className="absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r from-emerald-400 to-emerald-500" />
                    {/* Ícono de mesa */}
                    <div className="relative">
                      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-emerald-600 text-white font-bold text-sm shadow-md shadow-emerald-500/30 transition-transform duration-200 group-hover:scale-110 group-hover:rotate-3">
                        {getTableIcon(table.name)}
                      </div>
                      {/* Punto de pulso */}
                      <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                        <span className="relative inline-flex h-3.5 w-3.5 rounded-full bg-emerald-500 ring-2 ring-white" />
                      </span>
                    </div>
                    <span className="text-sm font-bold text-cocoa-900">{table.name}</span>
                    <span className="badge-ready">Disponible</span>
                    <span className="text-[11px] font-medium text-cocoa-300 opacity-0 group-hover:opacity-100 transition-opacity duration-200">Tocar para abrir pedido</span>
                  </button>
                )}

                {table.status === 'OCCUPIED' && (
                  <div className="relative w-full overflow-hidden rounded-2xl border-2 border-amber-200/70 bg-white p-5 flex flex-col items-center gap-2 shadow-sm shadow-cocoa-900/5">
                    <span className="absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r from-amber-400 to-amber-500" />
                    <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400 to-amber-600 text-white font-bold text-sm shadow-md shadow-amber-500/30">
                      {getTableIcon(table.name)}
                    </div>
                    <span className="text-sm font-bold text-cocoa-900">{table.name}</span>
                    <span className="badge-pending">Ocupada</span>
                    <div className="flex gap-2 mt-1.5 w-full">
                      <button onClick={() => openExistingTable(table)} className="btn-secondary flex-1 py-1.5 px-2 text-xs"><ShoppingCart size={13} /> Agregar</button>
                      <button onClick={() => openCloseTable(table)} className="btn-primary flex-1 py-1.5 px-2 text-xs"><Receipt size={13} /> Cobrar</button>
                    </div>
                  </div>
                )}

                {table.status === 'PENDING_PAYMENT' && (
                  <button
                    onClick={() => openCloseTable(table)}
                    className="group relative w-full overflow-hidden rounded-2xl border-2 border-red-200/70 bg-gradient-to-b from-red-50/50 to-white p-5 flex flex-col items-center gap-2 shadow-sm shadow-cocoa-900/5 transition-all duration-200 hover:border-red-400 hover:shadow-lg hover:shadow-red-500/10 hover:-translate-y-1 active:scale-[0.97] cursor-pointer"
                  >
                    <span className="absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r from-red-400 to-red-500" />
                    <div className="relative">
                      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-red-400 to-red-600 text-white font-bold text-sm shadow-md shadow-red-500/30 transition-transform duration-200 group-hover:scale-110">
                        {getTableIcon(table.name)}
                      </div>
                      {/* Alerta parpadeante */}
                      <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-60" />
                        <span className="relative inline-flex h-3.5 w-3.5 rounded-full bg-red-500 ring-2 ring-white" />
                      </span>
                    </div>
                    <span className="text-sm font-bold text-cocoa-900">{table.name}</span>
                    <span className="badge-cancelled">Por cobrar</span>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-red-500 px-3 py-1 text-[11px] font-semibold text-white shadow-md shadow-red-500/30 group-hover:shadow-lg group-hover:scale-105 transition-all">
                      <Receipt size={12} /> Cobrar ahora
                    </span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Pedidos para llevar */}
      {takeoutOrders.length > 0 && (
        <>
          <div className="divider" />
          <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-cocoa-900">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-cocoa-500 to-cocoa-700 text-milk-50 shadow-sm"><Package size={14} /></span>
            Pedidos para llevar
            <span className="ml-1 rounded-full bg-cocoa-100 px-2 py-0.5 text-[11px] font-semibold text-cocoa-700">{takeoutOrders.length}</span>
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 mb-4">
            {takeoutOrders.map((order) => (
              <div key={order.id} className="relative w-full overflow-hidden rounded-2xl border-2 border-cocoa-200/70 bg-white p-5 flex flex-col items-center gap-2 shadow-sm shadow-cocoa-900/5">
                <span className="absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r from-cocoa-500 to-cocoa-700" />
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-cocoa-500 to-cocoa-700 text-milk-50 shadow-md shadow-cocoa-600/30">
                  <Package size={22} />
                </div>
                <span className="text-sm font-bold text-cocoa-900 text-center leading-tight">{order.customerName || 'Cliente'}</span>
                <span className="text-sm font-bold text-cocoa-600">{formatCurrency(Number(order.total))}</span>
                <span className="badge-pending">En preparación</span>
                <div className="flex gap-2 mt-1.5 w-full">
                  <button onClick={async () => {
                    const res = await api.get<ApiResponse<Order>>(`/orders/${order.id}`);
                    if (res.success && res.data) {
                      setCurrentOrder(res.data);
                      setShowAddItemsModal(true);
                      fetchProducts();
                    }
                  }} className="btn-secondary flex-1 py-1.5 px-2 text-xs"><ShoppingCart size={13} /> Agregar</button>
                  <button onClick={async () => {
                    const res = await api.get<ApiResponse<Order>>(`/orders/${order.id}`);
                    if (res.success && res.data) {
                      setCurrentOrder(res.data);
                      setPayments([]);
                      setShowCloseModal(true);
                    }
                  }} className="btn-primary flex-1 py-1.5 px-2 text-xs"><Receipt size={13} /> Cobrar</button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* MODAL: Nuevo Pedido */}
      {showOrderModal && (
        <TableModal title={isTakeout ? 'Pedido para llevar' : `${selectedTable?.name} - Nuevo Pedido`} onClose={() => setShowOrderModal(false)}>
          <div className="flex flex-col sm:flex-row gap-3 sm:gap-4 h-full">
            <div className="flex-1 flex flex-col min-w-0 min-h-0">
              {isTakeout && (
                <div className="mb-3">
                  <label className="label">Nombre del cliente *</label>
                  <input type="text" className="input" placeholder="Nombre del cliente" value={customerNameInput}
                    onChange={e => setCustomerNameInput(e.target.value)} required />
                </div>
              )}
              <div className="mb-3">
                <label className="label">Nota para cocina (opcional)</label>
                <textarea className="input py-2" rows={2} placeholder="Ej: Sin sal, bien tostado..."
                  value={notesInput} onChange={e => setNotesInput(e.target.value)} />
              </div>
              <input type="text" placeholder="Buscar producto..." className="input mb-2 py-2 text-sm"
                value={search} onChange={e => setSearch(e.target.value)} />
              <PosProductPicker
                categories={categories}
                selectedCategory={selectedCategory}
                onSelectCategory={setSelectedCategory}
                products={filteredProducts}
                onAddProduct={addToCart}
              />
            </div>
            <div className="w-full sm:w-72 flex flex-col bg-milk-50/80 rounded-2xl border border-milk-200/90 shrink-0 max-h-64 sm:max-h-[70vh]">
              <div className="border-b border-milk-200/70 px-4 py-2.5 shrink-0"><h3 className="text-sm font-semibold text-cocoa-900">Pedido</h3></div>
              <div className="flex-1 overflow-y-auto px-3 py-2 min-h-0">
                {cart.length === 0 ? <p className="text-xs text-cocoa-300 text-center py-4">Selecciona productos</p> : (
                  <div className="space-y-1.5">
                    {cart.map(item => (
                      <div key={item.uid} className="flex items-center gap-2 bg-white rounded-xl p-2 text-xs shadow-sm shadow-cocoa-900/5 border border-milk-200/60">
                        <div className="flex-1 min-w-0">
                          {renderCartItemInfo(item)}
                        </div>
                        <div className="flex items-center gap-1">
                          <button onClick={() => updateQty(item.uid, -1)} className="flex h-6 w-6 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"><Minus size={12} /></button>
                          <span className="w-6 text-center font-semibold text-cocoa-800">{item.quantity}</span>
                          <button onClick={() => updateQty(item.uid, 1)} className="flex h-6 w-6 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"><Plus size={12} /></button>
                          <button onClick={() => removeFromCart(item.uid)} className="flex h-6 w-6 items-center justify-center rounded-lg bg-red-50 text-red-400 hover:bg-red-100 hover:text-red-600 transition-colors" title="Eliminar">
                            <Trash2 size={12} />
                          </button>
                        </div>
                        <span className="w-16 text-right font-semibold text-cocoa-700">{formatCurrency(item.subtotal)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="border-t border-milk-200/70 px-4 py-3 space-y-2 shrink-0 bg-white/60 rounded-b-2xl">
                <div className="flex justify-between text-sm"><span className="text-cocoa-500">Total</span><span className="font-bold text-cocoa-900 text-base">{formatCurrency(totalCart)}</span></div>
                <button onClick={submitOrder} disabled={cart.length === 0 || submitting} className="btn-primary w-full py-2 text-sm">
                  {submitting ? 'Enviando...' : 'Enviar a Cocina'}
                </button>
              </div>
            </div>
          </div>
        </TableModal>
      )}

      {/* MODAL: Agregar productos */}
      {showAddItemsModal && (
        <TableModal title={`${selectedTable?.name} - Agregar Productos`} onClose={() => setShowAddItemsModal(false)}>
          <div className="flex flex-col sm:flex-row gap-3 sm:gap-4 h-full">
            <div className="flex-1 flex flex-col min-w-0 min-h-0">
              <div className="mb-2">
                <h3 className="text-sm font-semibold text-cocoa-900 mb-1.5">Productos actuales</h3>
                <div className="bg-milk-50/80 rounded-xl border border-milk-200/70 p-3 text-xs space-y-1.5 max-h-40 overflow-y-auto">
                  {currentOrder?.items?.map(item => (
                    <div key={item.id} className="flex justify-between items-center text-cocoa-700 gap-2 bg-white rounded-lg px-2 py-1.5 border border-milk-200/60">
                      {renderOrderItemInfo(item)}
                      <div className="flex items-center gap-1 shrink-0">
                        {item.product?.category?.isCombo && (
                          <button
                            onClick={() => openComboSelector(item.product!, item)}
                            disabled={submitting}
                            className="flex h-6 w-6 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"
                            title="Editar elecciones del combo"
                          >
                            <Pencil size={12} />
                          </button>
                        )}
                        <button onClick={() => changeOrderItemQty(item, -1)} disabled={submitting} className="flex h-6 w-6 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"><Minus size={12} /></button>
                        <span className="w-5 text-center font-semibold text-cocoa-800">{item.quantity}</span>
                        <button onClick={() => changeOrderItemQty(item, 1)} disabled={submitting} className="flex h-6 w-6 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"><Plus size={12} /></button>
                        <button onClick={() => askDeleteOrderItem(item)} disabled={submitting} className="flex h-6 w-6 items-center justify-center rounded-lg bg-red-50 text-red-400 hover:bg-red-100 hover:text-red-600 transition-colors" title="Eliminar del pedido">
                          <Trash2 size={12} />
                        </button>
                      </div>
                      <span className="font-medium shrink-0 w-14 text-right">{formatCurrency(item.subtotal)}</span>
                    </div>
                  ))}
                  {(!currentOrder?.items || currentOrder.items.length === 0) && <p className="text-cocoa-300">Sin productos</p>}
                </div>
              </div>
              <input type="text" placeholder="Buscar producto..." className="input mb-2 py-2 text-sm"
                value={search} onChange={e => setSearch(e.target.value)} />
              <PosProductPicker
                categories={categories}
                selectedCategory={selectedCategory}
                onSelectCategory={setSelectedCategory}
                products={filteredProducts}
                onAddProduct={addToCart}
              />
            </div>
            <div className="w-full sm:w-72 flex flex-col bg-milk-50/80 rounded-2xl border border-milk-200/90 shrink-0 max-h-64 sm:max-h-[70vh]">
              <div className="border-b border-milk-200/70 px-4 py-2.5 shrink-0"><h3 className="text-sm font-semibold text-cocoa-900">Nuevos productos</h3></div>
              <div className="flex-1 overflow-y-auto px-3 py-2 min-h-0">
                {cart.length === 0 ? <p className="text-xs text-cocoa-300 text-center py-4">Selecciona productos</p> : (
                  <div className="space-y-1.5">
                    {cart.map(item => (
                      <div key={item.uid} className="flex items-center gap-2 bg-white rounded-xl p-2 text-xs shadow-sm shadow-cocoa-900/5 border border-milk-200/60">
                        <div className="flex-1 min-w-0">
                          {renderCartItemInfo(item)}
                        </div>
                        <div className="flex items-center gap-1">
                          <button onClick={() => updateQty(item.uid, -1)} className="flex h-6 w-6 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"><Minus size={12} /></button>
                          <span className="w-6 text-center font-semibold text-cocoa-800">{item.quantity}</span>
                          <button onClick={() => updateQty(item.uid, 1)} className="flex h-6 w-6 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"><Plus size={12} /></button>
                          <button onClick={() => removeFromCart(item.uid)} className="flex h-6 w-6 items-center justify-center rounded-lg bg-red-50 text-red-400 hover:bg-red-100 hover:text-red-600 transition-colors" title="Eliminar">
                            <Trash2 size={12} />
                          </button>
                        </div>
                        <span className="w-16 text-right font-semibold text-cocoa-700">{formatCurrency(item.subtotal)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="border-t border-milk-200/70 px-4 py-3 shrink-0 bg-white/60 rounded-b-2xl">
                <button onClick={submitAddItems} disabled={cart.length === 0 || submitting} className="btn-primary w-full py-2 text-sm">
                  {submitting ? 'Enviando...' : 'Agregar y enviar a Cocina'}
                </button>
              </div>
            </div>
          </div>
        </TableModal>
      )}

      {/* MODAL: Cerrar y Cobrar */}
      {showCloseModal && currentOrder && (
        <TableModal title={`${selectedTable?.name} - Cerrar Cuenta`} onClose={() => setShowCloseModal(false)}>
          <div className="flex flex-col sm:flex-row gap-4 sm:gap-6 h-full">
            {/* Columna izquierda — Productos consumidos */}
            <div className="flex-1 flex flex-col min-w-0">
              <h4 className="text-sm font-semibold text-cocoa-900 mb-3">Productos consumidos</h4>
              <div className="flex-1 overflow-y-auto bg-milk-50/80 rounded-2xl border border-milk-200/70 p-4 space-y-2">
                {currentOrder.items?.map(item => (
                  <div key={item.id} className="flex justify-between items-center bg-white rounded-xl px-3 py-2.5 shadow-sm shadow-cocoa-900/5 border border-milk-200/60">
                    <div className="min-w-0 flex-1 text-sm">
                      {renderOrderItemInfo(item)}
                    </div>
                    <div className="flex items-center gap-1 shrink-0 ml-2">
                      {item.product?.category?.isCombo && (
                        <button
                          onClick={() => openComboSelector(item.product!, item)}
                          disabled={submitting}
                          className="flex h-7 w-7 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"
                          title="Editar elecciones del combo"
                        >
                          <Pencil size={13} />
                        </button>
                      )}
                      <button onClick={() => changeOrderItemQty(item, -1)} disabled={submitting} className="flex h-7 w-7 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"><Minus size={12} /></button>
                      <span className="w-6 text-center font-semibold text-cocoa-800 text-sm">{item.quantity}</span>
                      <button onClick={() => changeOrderItemQty(item, 1)} disabled={submitting} className="flex h-7 w-7 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"><Plus size={12} /></button>
                      <button onClick={() => askDeleteOrderItem(item)} disabled={submitting} className="flex h-7 w-7 items-center justify-center rounded-lg bg-red-50 text-red-400 hover:bg-red-100 hover:text-red-600 transition-colors" title="Eliminar del pedido">
                        <Trash2 size={13} />
                      </button>
                      <span className="text-sm font-semibold text-cocoa-900 w-16 text-right">{formatCurrency(item.subtotal)}</span>
                    </div>
                  </div>
                ))}
                <div className="border-t border-milk-200 pt-3 mt-3 flex justify-between items-center">
                  <span className="text-base font-bold text-cocoa-900">Total</span>
                  <span className="text-lg font-bold text-cocoa-600">{formatCurrency(Number(currentOrder.total))}</span>
                </div>
              </div>
            </div>

            {/* Columna derecha — Formas de Pago */}
            <div className="w-full sm:w-[420px] flex flex-col shrink-0">
              <h4 className="text-sm font-semibold text-cocoa-900 mb-3">Formas de Pago</h4>
              <div className="flex-1 overflow-y-auto space-y-3 pr-1">
                {payments.map((payment, idx) => (
                  <div key={idx} className={`rounded-xl border p-4 space-y-3 shadow-sm ${
                    payment.method !== 'CASH' && !payment.referenceNumber && payment.amount > 0 ? 'border-red-300 bg-red-50/40' :
                    payment.method !== 'CASH' && payment.referenceNumber ? 'border-emerald-300 bg-emerald-50/40' :
                    'border-milk-200/90 bg-white'
                  }`}>
                    <div className="flex items-center gap-2">
                      <select value={payment.method} onChange={e => {
                        const next = [...payments]; next[idx] = { ...next[idx], method: e.target.value as PaymentMethod, referenceNumber: '' }; setPayments(next);
                      }} className="input text-sm flex-1">
                        <option value="CASH">Efectivo</option>
                        <option value="CARD">Tarjeta</option>
                        <option value="TRANSFER">Transferencia</option>
                        <option value="DEUNA">Deuna</option>
                        <option value="PANAPAY">PanaPay</option>
                      </select>
                      <input type="number" step="0.01" className="input w-28 text-sm" placeholder="Monto" value={payment.amount || ''}
                        onChange={e => { const next = [...payments]; next[idx].amount = parseFloat(e.target.value) || 0; setPayments(next); }} />
                      {payments.length > 1 && (
                        <button onClick={() => setPayments(prev => prev.filter((_, i) => i !== idx))} className="text-red-400 hover:text-red-600 transition-colors p-1">
                          <X size={16} />
                        </button>
                      )}
                    </div>
                    {payment.method !== 'CASH' && (
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-xs text-cocoa-400">N° de comprobante</label>
                          {payment.amount > 0 && !payment.referenceNumber && (
                            <span className="text-xs text-red-500 font-medium">Requerido</span>
                          )}
                        </div>
                        <input type="text" className={`input text-sm ${payment.amount > 0 && !payment.referenceNumber ? 'border-red-400 focus:ring-red-500/10' : ''}`}
                          placeholder="N° de comprobante" value={payment.referenceNumber}
                          onChange={e => { const next = [...payments]; next[idx].referenceNumber = e.target.value; setPayments(next); }} />
                      </div>
                    )}
                    {payment.method === 'CASH' && (
                      <div>
                        <input type="number" step="0.01" className={`input text-sm ${payment.amount > 0 && Number(payment.cashReceived || 0) < payment.amount ? 'border-amber-400' : ''}`}
                          placeholder="Monto recibido" value={payment.cashReceived || ''}
                          onChange={e => { const next = [...payments]; next[idx].cashReceived = parseFloat(e.target.value) || 0; setPayments(next); }} />
                        {Number(payment.cashReceived || 0) > 0 && (
                          <div className="mt-1.5 text-xs">
                            {Number(payment.cashReceived) >= payment.amount ? (
                              <span className="text-emerald-600 font-medium">Cambio: {formatCurrency(Number(payment.cashReceived) - payment.amount)}</span>
                            ) : (
                              <span className="text-amber-600 font-medium">Faltan: {formatCurrency(payment.amount - Number(payment.cashReceived))}</span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <button onClick={() => setPayments(prev => [...prev, { method: 'CASH', amount: 0, referenceNumber: '', cashReceived: 0 }])}
                className="btn-secondary w-full text-sm mt-3">+ Agregar forma de pago</button>

              <div className="rounded-xl bg-milk-50/80 border border-milk-200/70 p-3.5 space-y-1.5 mt-3">
                <div className="flex justify-between text-sm">
                  <span className="text-cocoa-400">Total del pedido:</span>
                  <span className="font-semibold text-cocoa-800">{formatCurrency(Number(currentOrder.total))}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-cocoa-400">Total pagos:</span>
                  <span className={`font-semibold ${Math.abs(Number(currentOrder.total) - paymentTotal) < 0.01 && paymentTotal > 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                    {formatCurrency(paymentTotal)}
                  </span>
                </div>
                {paymentTotal === 0 && payments.length > 0 && (
                  <p className="text-xs text-amber-600 font-medium text-center pt-1">Ingresa los montos de pago</p>
                )}
                {paymentTotal > 0 && Math.abs(Number(currentOrder.total) - paymentTotal) > 0.01 && (
                  <div className="bg-red-50 border border-red-200 rounded-lg p-2 text-center">
                    <p className="text-xs font-semibold text-red-700">
                      {paymentTotal < Number(currentOrder.total)
                        ? `Falta ${formatCurrency(Number(currentOrder.total) - paymentTotal)} para completar el total`
                        : `Hay un excedente de ${formatCurrency(paymentTotal - Number(currentOrder.total))}`}
                    </p>
                  </div>
                )}
              </div>
              {/* Alerta: cocina pendiente — no se puede cobrar */}
              {kitchenPending && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 flex items-start gap-2.5">
                  <ChefHat size={18} className="text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-amber-800">Hay productos en preparación</p>
                    <p className="text-xs text-amber-700 mt-0.5">
                      Espera a que la cocina marque todo como listo antes de cobrar.
                      Se actualiza automáticamente.
                    </p>
                  </div>
                </div>
              )}
              <div className="flex gap-3 mt-4">
                <button onClick={() => setShowCloseModal(false)} className="btn-secondary flex-1">Cancelar</button>
                <button
                  onClick={submitClose}
                  disabled={submitting || kitchenPending || Math.abs(Number(currentOrder.total) - paymentTotal) > 0.01 || paymentTotal === 0}
                  className="btn-primary flex-1"
                  title={kitchenPending ? 'Espera a que la cocina termine' : undefined}
                >
                  {kitchenPending ? (
                    <><ChefHat size={16} /> En preparación...</>
                  ) : submitting ? 'Procesando...' : 'Cobrar y Cerrar'}
                </button>
              </div>
            </div>
          </div>
        </TableModal>
      )}

      {/* MODAL: Tipo de comprobante (Consumidor final vs Factura) */}
      {showInvoiceModal && (
        <div className="modal-overlay">
          {/* No se cierra tocando fuera — solo los botones internos cierran */}
          <div className="w-full max-w-md modal-content mx-2 sm:mx-0" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-milk-200/70 px-6 py-4 bg-gradient-to-r from-milk-50/60 to-transparent rounded-t-3xl">
              <h2 className="text-base font-semibold text-cocoa-900 flex items-center gap-2.5">
                <span className="h-5 w-1 rounded-full bg-gradient-to-b from-cocoa-500 to-cocoa-700" />
                Tipo de comprobante
              </h2>
              {!showInvoiceForm && !invoiceResult && (
                <button onClick={() => setShowInvoiceModal(false)} className="btn-ghost p-1.5 rounded-xl hover:bg-milk-100">
                  <X size={18} />
                </button>
              )}
            </div>

            {!showInvoiceForm && !invoiceResult && (
              <div className="p-5 space-y-3">
                <p className="text-sm text-cocoa-500">¿Cómo deseas facturar esta venta?</p>

                {/* Opción 1: Consumidor final */}
                <button
                  onClick={() => setShowInvoiceModal(false)}
                  className="w-full flex items-center gap-4 rounded-2xl border-2 border-milk-200 bg-white p-4 text-left transition-all duration-150 hover:border-cocoa-300 hover:shadow-md hover:-translate-y-0.5"
                >
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-milk-100 text-cocoa-500">
                    <Receipt size={22} />
                  </span>
                  <span className="flex-1">
                    <span className="block text-sm font-semibold text-cocoa-900">Consumidor final</span>
                    <span className="block text-xs text-cocoa-400 mt-0.5">Cierra la venta sin factura electrónica</span>
                  </span>
                  <ChevronRight size={16} className="text-cocoa-300" />
                </button>

                {/* Opción 2: Factura electrónica */}
                <button
                  onClick={() => setShowInvoiceForm(true)}
                  className="w-full flex items-center gap-4 rounded-2xl border-2 border-cocoa-200 bg-cocoa-50/40 p-4 text-left transition-all duration-150 hover:border-cocoa-500 hover:shadow-md hover:-translate-y-0.5"
                >
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cocoa-500 to-cocoa-700 text-milk-50">
                    <FileText size={22} />
                  </span>
                  <span className="flex-1">
                    <span className="block text-sm font-semibold text-cocoa-900">Factura electrónica (SRI)</span>
                    <span className="block text-xs text-cocoa-500 mt-0.5">Llena los datos del cliente y emite contra el SRI</span>
                  </span>
                  <ChevronRight size={16} className="text-cocoa-400" />
                </button>
              </div>
            )}

            {showInvoiceForm && (
              <>
                <div className="p-5 space-y-4">
                  <button
                    onClick={() => { setShowInvoiceForm(false); setInvoiceResult(null); }}
                    className="inline-flex items-center gap-1.5 text-xs text-cocoa-400 hover:text-cocoa-600 transition-colors"
                  >
                    <ChevronLeft size={14} /> Volver
                  </button>
                  <p className="text-sm text-cocoa-500">Ingresa los datos del cliente para emitir la factura.</p>

                  <div>
                    <label className="label">Nombre completo *</label>
                    <input className="input" placeholder="Ej: Juan Pérez" value={invoiceData.invoiceName}
                      onChange={e => setInvoiceData({ ...invoiceData, invoiceName: e.target.value })} />
                  </div>
                  <div>
                    <label className="label">Cédula / RUC *</label>
                    <div className="relative">
                      <input
                        className="input pr-20"
                        inputMode="numeric"
                        placeholder="Ej: 1712345678 (cédula) o 1790000000001 (RUC)"
                        value={invoiceData.invoiceDocId}
                        onChange={(e) => handleDocIdChange(e.target.value)}
                      />
                      {getDocType(invoiceData.invoiceDocId) && (
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-cocoa-900/5 border border-cocoa-900/10 px-2 py-0.5 text-[10px] font-semibold text-cocoa-500">
                          {getDocType(invoiceData.invoiceDocId)}
                        </span>
                      )}
                      {customerSuggestions.length > 0 && (
                        <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-milk-200 bg-white shadow-lg">
                          {customerSuggestions.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => applyCustomer(c)}
                              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-milk-100 transition-colors"
                            >
                              <span className="font-medium text-cocoa-800">{c.name}</span>
                              <span className="text-cocoa-400">{c.docId}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <p className="mt-1 text-[10px] text-cocoa-400">
                      {getDocType(invoiceData.invoiceDocId) === 'Cédula' ? '10 dígitos' : getDocType(invoiceData.invoiceDocId) === 'RUC' ? '13 dígitos' : 'Se autocompleta con clientes ya guardados'}
                    </p>
                  </div>
                  <div>
                    <label className="label">Correo electrónico</label>
                    <input type="email" className="input" placeholder="ejemplo@correo.com" value={invoiceData.invoiceEmail}
                      onChange={e => setInvoiceData({ ...invoiceData, invoiceEmail: e.target.value })} />
                  </div>
                  <div>
                    <label className="label">Teléfono</label>
                    <input className="input" placeholder="0999999999" value={invoiceData.invoicePhone}
                      onChange={e => setInvoiceData({ ...invoiceData, invoicePhone: e.target.value })} />
                  </div>
                  <div>
                    <label className="label">Dirección</label>
                    <input className="input" placeholder="Latacunga" value={invoiceData.invoiceAddress}
                      onChange={e => setInvoiceData({ ...invoiceData, invoiceAddress: e.target.value })} />
                  </div>
                </div>
                {invoiceResult && (
                  <div className="px-5 pb-2">
                    {invoiceResult.estado === 'AUTORIZADO' ? (
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 space-y-1.5">
                        <p className="text-sm font-semibold text-emerald-700 flex items-center gap-1.5">
                          <CheckCircle size={15} /> Factura AUTORIZADA
                        </p>
                        <div className="text-xs text-emerald-700 space-y-0.5">
                          <p className="break-all"><span className="font-medium">Clave:</span> {invoiceResult.claveAcceso}</p>
                          <p className="break-all"><span className="font-medium">Autorización:</span> {invoiceResult.numeroAutorizacion}</p>
                          {invoiceResult.emailEnviado === true && (
                            <p className="flex items-center gap-1 text-emerald-600 font-medium">
                              <CheckCircle size={12} /> Correo enviado al cliente
                            </p>
                          )}
                          {invoiceResult.emailEnviado === false && (
                            <p className="text-[10px] text-amber-600">
                              ⚠️ No se pudo enviar el correo{invoiceResult.emailError ? `: ${invoiceResult.emailError}` : ''}
                            </p>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-red-200 bg-red-50 p-3.5">
                        <p className="text-sm font-semibold text-red-700 flex items-center gap-1.5">
                          <XCircle size={15} /> SRI: {invoiceResult.estado || 'ERROR'}
                        </p>
                        <div className="mt-1.5 space-y-1 max-h-28 overflow-y-auto">
                          {(invoiceResult.mensajes || []).map((m, i) => (
                            <p key={i} className="text-xs text-red-600">
                              <span className="font-medium">{m.identificador}:</span> {m.mensaje}
                              {m.informacionAdicional && (
                                <span className="block mt-0.5 text-[11px] text-red-500/90 font-medium">{m.informacionAdicional}</span>
                              )}
                            </p>
                          ))}
                        </div>
                        {invoiceResult.claveAcceso && (
                          <p className="mt-1.5 text-[10px] text-red-500 break-all">Clave: {invoiceResult.claveAcceso}</p>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <div className="flex gap-3 border-t border-milk-200/70 px-6 py-4">
                  {invoiceResult ? (
                    /* Ya se emitió — solo mostrar Cerrar */
                    <button
                      onClick={() => {
                        const updated = { ...invoiceOrderRef, ...invoiceData, numeroAutorizacion: invoiceResult.numeroAutorizacion, claveAcceso: invoiceResult.claveAcceso };
                        printReceipt(updated);
                        setShowInvoiceModal(false);
                      }}
                      className="btn-primary flex-1"
                    >
                      <CheckCircle size={16} /> Cerrar
                    </button>
                  ) : (
                    <>
                      <button
                        onClick={() => {
                          // Si está en el formulario, vuelve a la selección de tipo
                          if (showInvoiceForm) {
                            setShowInvoiceForm(false);
                            setInvoiceResult(null);
                          } else {
                            setShowInvoiceModal(false);
                          }
                        }}
                        className="btn-secondary flex-1"
                      >
                        {showInvoiceForm ? 'Atrás' : 'Cancelar'}
                      </button>
                      <button onClick={async () => {
                    if (!invoiceData.invoiceName.trim() || !invoiceData.invoiceDocId.trim()) {
                      toast.error('Nombre y cédula son requeridos');
                      return;
                    }
                    if (!invoiceOrderRef) return;
                    try {
                      const res = await api.patch<any>(`/orders/${invoiceOrderRef.id}/invoice`, invoiceData);
                      if (res.success) {
                        toast.success('Datos de factura guardados');
                        // Guardar cliente para futuras facturas (opcional, no bloquea)
                        await saveCustomer();
                        setEmittingInvoice(true);
                        setInvoiceResult(null);
                        try {
                          const emitRes = await api.post<any>(`/orders/${invoiceOrderRef.id}/emit-invoice`);
                          if (emitRes.success && emitRes.data) {
                            setInvoiceResult({
                              claveAcceso: emitRes.data.claveAcceso,
                              numeroAutorizacion: emitRes.data.numeroAutorizacion,
                              estado: emitRes.data.estado,
                              mensajes: emitRes.data.mensajes || [],
                              emailEnviado: emitRes.data.emailEnviado,
                              emailError: emitRes.data.emailError,
                            });
                            if (emitRes.data.estado === 'AUTORIZADO') {
                              toast.success('Factura electrónica AUTORIZADA por el SRI');
                            } else {
                              toast.error(`SRI: ${emitRes.data.estado}`);
                            }
                          }
                        } catch (emitErr: any) {
                          setInvoiceResult({
                            estado: 'ERROR',
                            mensajes: [{ identificador: 'EMIT', mensaje: emitErr?.response?.data?.error || emitErr?.message || 'Error al emitir' }],
                          });
                          toast.error(emitErr?.response?.data?.error || 'Error al emitir factura con el SRI');
                        } finally {
                          setEmittingInvoice(false);
                        }
                      }
                    } catch (err: any) {
                      toast.error(err?.response?.data?.error || err?.message || 'Error al guardar factura');
                    }
                  }} className="btn-primary flex-1" disabled={emittingInvoice}>
                    {emittingInvoice ? (
                      <><Loader2 size={16} className="animate-spin" /> Emitiendo contra el SRI...</>
                    ) : (
                      'Emitir factura'
                    )}
                  </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* MODAL: Combo selector */}
      {showComboModal && comboProduct && (
        <div className="modal-overlay" onClick={closeComboModal}>
          <div className="w-full max-w-lg modal-content max-h-[90vh] flex flex-col mx-2 sm:mx-0" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-milk-200/70 px-6 py-4 shrink-0 bg-gradient-to-r from-milk-50/60 to-transparent rounded-t-3xl">
              <h2 className="text-base font-semibold text-cocoa-900 flex items-center gap-2.5">
                <span className="h-5 w-1 rounded-full bg-gradient-to-b from-cocoa-500 to-cocoa-700" />
                {editingComboItem ? `Editar ${comboProduct.name}` : `Personalizar ${comboProduct.name}`}
              </h2>
              <button onClick={closeComboModal} className="btn-ghost p-1.5 rounded-xl hover:bg-milk-100"><X size={18} /></button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              <div className="flex items-center gap-3 rounded-xl bg-cocoa-50/50 border border-cocoa-200/60 p-3">
                <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-cocoa-500 to-cocoa-700 text-milk-50 font-bold shadow-md">
                  <Layers size={20} />
                </span>
                <div className="flex-1">
                  <p className="font-semibold text-cocoa-900">{comboProduct.name}</p>
                  <p className="text-sm font-bold text-cocoa-600">{formatCurrency(Number(comboProduct.price))}</p>
                  {(() => {
                    const extras = roundMoney(comboUnitPrice(comboProduct, buildComboSelections()) - Number(comboProduct.price));
                    return extras > 0 ? (
                      <p className="text-[11px] font-semibold text-emerald-700">Incluye cambios/adicionales: +{formatCurrency(extras)}</p>
                    ) : null;
                  })()}
                </div>
                {editingComboItem && (
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => setEditingQty(q => Math.max(1, q - 1))} className="flex h-8 w-8 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"><Minus size={14} /></button>
                    <span className="w-7 text-center font-bold text-cocoa-900">{editingQty}</span>
                    <button onClick={() => setEditingQty(q => q + 1)} className="flex h-8 w-8 items-center justify-center rounded-lg bg-milk-100 text-cocoa-600 hover:bg-milk-200 transition-colors"><Plus size={14} /></button>
                  </div>
                )}
              </div>

              {comboLines.length === 0 && (
                <p className="text-center text-cocoa-300 py-8">Este combo no tiene opciones configuradas</p>
              )}

              {comboLines.map(line => {
                const selectedForLine = comboSelections[line.id] || [];
                const changeDraft = comboChangeDraft?.lineId === line.id ? comboChangeDraft : null;
                const changeTarget = changeDraft ? selectedForLine.find(sel => sel.productId === changeDraft.productId) : undefined;
                const changeTargetProduct = changeDraft && changeTarget ? getComboSelectionProduct(line, changeTarget) : undefined;
                const changeKind = changeTarget ? getProductKind(changeTargetProduct || { name: changeTarget.productName }) : 'other';
                const changeKindLabel = changeKind === 'sandwich' ? 'sánduche' : changeKind === 'beverage' ? 'bebida' : 'producto';
                const changeCandidates = changeDraft && changeTarget ? getComboChangeCandidates(line, changeTarget) : [];
                const changeCandidatesByCategory = changeCandidates.reduce<Record<string, Product[]>>((acc, prod) => {
                  const key = prod.category?.name || 'Otros';
                  if (!acc[key]) acc[key] = [];
                  acc[key].push(prod);
                  return acc;
                }, {});
                return (
                <div key={line.id} className="space-y-2.5">
                  <div className="flex items-center gap-2">
                    <span className="h-5 w-1 rounded-full bg-gradient-to-b from-cocoa-400 to-cocoa-600" />
                    <p className="text-sm font-semibold text-cocoa-900">{line.label}</p>
                    {line.required && <span className="text-[10px] text-red-500 font-medium">*Requerido</span>}
                    <span className="text-[10px] text-cocoa-300 ml-auto">
                      {line.minSelect === line.maxSelect
                        ? `Selecciona ${line.minSelect}`
                        : `Min ${line.minSelect} · Max ${line.maxSelect}`} ({selectedForLine.length}/{line.maxSelect})
                    </span>
                  </div>

                  {/* Seleccionados (incluye cambios por producto simple) */}
                  {selectedForLine.length > 0 && (
                    <div className="space-y-1.5">
                      {selectedForLine.map(sel => (
                        <div key={sel.productId} className="flex flex-wrap items-center gap-1.5 rounded-xl border border-cocoa-200/70 bg-white px-2.5 py-2">
                          {sel.isCustom && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-800">Cambio</span>
                          )}
                          <span className="text-sm font-medium text-cocoa-800">{sel.productName}</span>
                          {sel.extraPrice > 0 && (
                            <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                              +{formatCurrency(sel.extraPrice)}
                            </span>
                          )}
                          <div className="ml-auto flex flex-wrap items-center gap-1">
                            {sel.breadEligible && (
                              <>
                                {(['PAN', 'FOCACCIA'] as BreadType[]).map(bt => (
                                  <button
                                    key={bt}
                                    type="button"
                                    onClick={() => setComboSelectionBread(line.id, sel.productId, bt)}
                                    className={`rounded-lg border px-2 py-1 text-[10px] font-semibold transition-colors ${
                                      sel.breadType === bt
                                        ? 'border-cocoa-600 bg-cocoa-600 text-milk-50'
                                        : 'border-milk-200 bg-white text-cocoa-500 hover:bg-milk-100'
                                    }`}
                                  >
                                    {bt === 'PAN' ? 'Pan' : `Focaccia +$${FOCACCIA_EXTRA.toFixed(2)}`}
                                  </button>
                                ))}
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => openComboChange(line, sel)}
                              className="rounded-lg border border-cocoa-200 bg-white px-2 py-1 text-[10px] font-semibold text-cocoa-600 hover:border-cocoa-400 hover:bg-cocoa-50 transition-colors"
                              title="Cambiar por otro producto del mismo tipo"
                            >
                              Cambiar
                            </button>
                            <button
                              type="button"
                              onClick={() => removeComboSelection(line.id, sel.productId)}
                              className="rounded-full p-1 text-cocoa-300 hover:bg-red-50 hover:text-red-500"
                              title="Quitar selección"
                            >
                              <X size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {changeDraft && changeTarget && (
                    <div className="rounded-xl border-2 border-amber-300 bg-amber-50/70 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-amber-900">
                          Cambiar <span className="font-bold">{changeTarget.productName}</span> por {changeKind === 'beverage' ? 'una' : 'un'} {changeKindLabel} simple
                        </p>
                        <button
                          type="button"
                          onClick={() => setComboChangeDraft(null)}
                          className="rounded-lg p-1 text-cocoa-400 hover:bg-white hover:text-cocoa-700"
                          title="Cancelar cambio"
                        >
                          <X size={14} />
                        </button>
                      </div>
                      <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                        <div className="flex-1 min-w-0">
                          <label className="block text-[10px] font-semibold text-cocoa-500 mb-0.5">Nuevo {changeKindLabel}</label>
                          <select
                            className="input text-xs py-1.5 w-full"
                            value={changeDraft.newProductId}
                            onChange={e => setComboChangeDraft(prev => prev ? { ...prev, newProductId: e.target.value } : prev)}
                          >
                            <option value="">Elegir {changeKindLabel}...</option>
                            {Object.entries(changeCandidatesByCategory).map(([catName, prods]) => (
                              <optgroup key={catName} label={catName}>
                                {prods.map(prod => (
                                  <option key={prod.id} value={prod.id}>{prod.name} — {formatCurrency(Number(prod.price))}</option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                        </div>
                        <div className="sm:w-32">
                          <label className="block text-[10px] font-semibold text-cocoa-500 mb-0.5">Valor adicional ($)</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            className="input text-xs py-1.5 w-full"
                            value={changeDraft.extraPrice}
                            onChange={e => setComboChangeDraft(prev => prev ? { ...prev, extraPrice: e.target.value } : prev)}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => confirmComboChange(line)}
                          disabled={!changeDraft.newProductId}
                          className="btn-primary text-xs py-1.5 px-3 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <CheckCircle size={13} /> Confirmar cambio
                        </button>
                      </div>
                      {changeCandidates.length === 0 && (
                        <p className="text-[10px] text-cocoa-400">
                          No hay {changeKindLabel === 'sánduche' ? 'sánduches' : changeKindLabel === 'bebida' ? 'bebidas' : 'productos'} disponibles para cambiar.
                        </p>
                      )}
                      <p className="text-[10px] text-cocoa-400">
                        El producto original se reemplaza y no se envía a cocina. El valor adicional (0 por defecto) se suma al precio del combo.
                      </p>
                    </div>
                  )}

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {/* Group products by category */}
                    {(() => {
                      const groups = new Map<string, NonNullable<typeof line.comboLineProducts>>();
                      (line.comboLineProducts || []).forEach(clp => {
                        const catName = clp.product.category?.name || 'Otros';
                        if (!groups.has(catName)) groups.set(catName, []);
                        groups.get(catName)!.push(clp);
                      });
                      return Array.from(groups.entries()).map(([catName, clps]) => (
                        <div key={catName} className="col-span-full space-y-1.5">
                          <p className="text-[11px] font-semibold text-cocoa-400 uppercase tracking-wider">{catName}</p>
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {(clps || []).map(clp => {
                              const opt = clp.product;
                              const isSelected = selectedForLine.some(sel => sel.productId === opt.id);
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => toggleComboSelection(line.id, opt, line.maxSelect)}
                                  className={`relative flex items-center gap-2 rounded-xl border-2 px-3 py-2.5 text-left transition-all duration-150 ${
                                    isSelected
                                      ? 'border-cocoa-500 bg-cocoa-50 shadow-md shadow-cocoa-500/20'
                                      : 'border-milk-200 bg-white hover:border-cocoa-300 hover:shadow-sm'
                                  }`}
                                >
                                  <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-bold ${
                                    isSelected ? 'bg-cocoa-600 text-milk-50' : 'bg-milk-100 text-cocoa-400'
                                  }`}>
                                    {isSelected ? '✓' : ''}
                                  </span>
                                  <span className={`text-sm font-medium ${isSelected ? 'text-cocoa-900' : 'text-cocoa-600'}`}>
                                    {opt.name}
                                    {supportsBreadChoice(opt) && (
                                      <span className="block text-[9px] font-semibold text-amber-600">Pan / Focaccia +${FOCACCIA_EXTRA.toFixed(2)}</span>
                                    )}
                                  </span>
                                  {isSelected && (
                                    <span className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-cocoa-600 text-milk-50 text-[9px] font-bold shadow-md">
                                      ✓
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ));
                    })()}
                    {(line.comboLineProducts || []).length === 0 && (
                      <p className="text-xs text-cocoa-300 col-span-full text-center py-3">
                        No hay productos disponibles en esta categoría
                      </p>
                    )}
                  </div>
                </div>
              );})}
            </div>
            <div className="border-t border-milk-200/70 px-6 py-4 shrink-0 flex gap-3">
              <button onClick={closeComboModal} className="btn-secondary flex-1">Cancelar</button>
              <button onClick={confirmComboAction} disabled={submitting} className="btn-primary flex-1">
                {submitting ? 'Guardando...' : (() => {
                  const unitPrice = comboUnitPrice(comboProduct, buildComboSelections());
                  const total = roundMoney(unitPrice * (editingComboItem ? editingQty : 1));
                  return editingComboItem
                    ? `Guardar cambios — ${formatCurrency(total)}`
                    : `Agregar al pedido — ${formatCurrency(total)}`;
                })()}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Elegir pan o focaccia para sánduche simple */}
      {breadProduct && (
        <div className="modal-overlay" onClick={() => setBreadProduct(null)}>
          <div className="w-full max-w-sm modal-content mx-2 sm:mx-0 p-6" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-base font-semibold text-cocoa-900">Elige el pan</h2>
                <p className="text-xs text-cocoa-400">{breadProduct.name} — base {formatCurrency(Number(breadProduct.price))}</p>
              </div>
              <button onClick={() => setBreadProduct(null)} className="btn-ghost p-1.5 rounded-xl hover:bg-milk-100"><X size={18} /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => { const p = breadProduct; setBreadProduct(null); addProductToCart(p, 'PAN'); }}
                className="rounded-xl border-2 border-milk-200 bg-white p-4 text-left transition-colors hover:border-cocoa-300"
              >
                <p className="text-sm font-bold text-cocoa-900">Pan</p>
                <p className="text-xs text-cocoa-400 mt-0.5">Precio base</p>
                <p className="text-base font-bold text-cocoa-700 mt-2">{formatCurrency(Number(breadProduct.price))}</p>
              </button>
              <button
                type="button"
                onClick={() => { const p = breadProduct; setBreadProduct(null); addProductToCart(p, 'FOCACCIA'); }}
                className="rounded-xl border-2 border-amber-300 bg-amber-50 p-4 text-left transition-colors hover:border-amber-500"
              >
                <p className="text-sm font-bold text-cocoa-900">Focaccia</p>
                <p className="text-xs text-amber-700 mt-0.5">+{formatCurrency(FOCACCIA_EXTRA)}</p>
                <p className="text-base font-bold text-amber-800 mt-2">{formatCurrency(Number(breadProduct.price) + FOCACCIA_EXTRA)}</p>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Confirmar eliminación de producto */}
      {confirmDeleteItem && (
        <div className="modal-overlay" onClick={() => setConfirmDeleteItem(null)}>
          <div className="w-full max-w-sm modal-content mx-2 sm:mx-0 p-6" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-3 mb-4">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-500">
                <Trash2 size={20} />
              </span>
              <div>
                <h2 className="text-base font-semibold text-cocoa-900">Eliminar producto</h2>
                <p className="text-xs text-cocoa-400">
                  {selectedTable?.name || 'Para llevar'}
                </p>
              </div>
            </div>
            <p className="text-sm text-cocoa-600 leading-relaxed">
              ¿Eliminar <span className="font-semibold text-cocoa-800">"{confirmDeleteItem.product?.name || 'Producto'}"</span> del pedido?<br />
              <span className="text-xs text-cocoa-400">Se quitará también de la cuenta y del total.</span>
            </p>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setConfirmDeleteItem(null)} className="btn-secondary flex-1">Cancelar</button>
              <button onClick={confirmDeleteOrderItem} disabled={submitting} className="flex-1 rounded-xl bg-red-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-600 transition-colors">
                Eliminar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StatusLegend({ color, label }: { color: string; label: string }) {
  return <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-milk-200/80 text-[11px] font-medium text-cocoa-400 shadow-sm"><div className={`w-2.5 h-2.5 rounded-full ${color} shadow-sm`} />{label}</div>;
}

/**
 * Selector de productos con categorías y grid de productos.
 * - Móvil (base): categorías en FILA HORIZONTAL scrolleable con nombre completo,
 *   productos debajo en 3 columnas. Todo con scroll propio.
 * - Pantallas grandes (sm+): sidebar vertical a la izquierda con texto completo
 *   (wrap en 2 líneas, sin truncar) y productos a la derecha en 3 columnas.
 * Las categorías se ordenan por sortOrder (secuencial) y luego por nombre.
 */
function PosProductPicker({ categories, selectedCategory, onSelectCategory, products, onAddProduct }: {
  categories: Category[];
  selectedCategory: string | null;
  onSelectCategory: (id: string | null) => void;
  products: Product[];
  onAddProduct: (p: Product) => void;
}) {
  // Ordenar por secuencial (sortOrder) y luego por nombre — red de seguridad
  const sortedCategories = [...categories].sort((a, b) =>
    (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name)
  );

  const btnBase = 'rounded-lg font-medium transition-all duration-150 shrink-0';
  const btnSelected = 'bg-cocoa-600 text-milk-50 shadow-sm';
  const btnIdle = 'bg-white text-cocoa-500 hover:bg-milk-100 border border-milk-200/80';

  return (
    <div className="flex flex-col sm:flex-row flex-1 min-h-0 gap-2">
      {/* MÓVIL: categorías horizontales scrolleables (nombre completo) */}
      <div className="sm:hidden flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1 shrink-0">
        <button
          onClick={() => onSelectCategory(null)}
          className={`${btnBase} px-3 py-2 text-xs whitespace-nowrap ${!selectedCategory ? btnSelected : btnIdle}`}
        >
          Todos
        </button>
        {sortedCategories.map(cat => (
          <button
            key={cat.id}
            onClick={() => onSelectCategory(cat.id)}
            className={`${btnBase} px-3 py-2 text-xs whitespace-nowrap ${selectedCategory === cat.id ? btnSelected : btnIdle}`}
          >
            {cat.name}
          </button>
        ))}
      </div>

      {/* DESKTOP: sidebar vertical a la izquierda (texto completo en 2 líneas) */}
      <div className="hidden sm:flex w-44 shrink-0 flex-col overflow-y-auto rounded-xl border border-milk-200/80 bg-milk-50/70 p-1.5 space-y-1 min-h-0">
        <button
          onClick={() => onSelectCategory(null)}
          className={`w-full text-left rounded-lg px-2.5 py-2.5 text-sm font-medium transition-all duration-150 ${!selectedCategory ? 'bg-cocoa-600 text-milk-50 shadow-sm' : 'text-cocoa-500 hover:bg-milk-100'}`}
        >
          Todos
        </button>
        {sortedCategories.map(cat => (
          <button
            key={cat.id}
            onClick={() => onSelectCategory(cat.id)}
            className={`w-full text-left rounded-lg px-2.5 py-2.5 text-sm font-medium transition-all duration-150 leading-tight ${selectedCategory === cat.id ? 'bg-cocoa-600 text-milk-50 shadow-sm' : 'text-cocoa-500 hover:bg-milk-100'}`}
          >
            {cat.name}
          </button>
        ))}
      </div>

      {/* Productos en 3 columnas — con scroll propio */}
      <div className="flex-1 overflow-y-auto min-w-0 min-h-0 pr-0.5">
        {products.length === 0 ? (
          <p className="text-xs text-cocoa-300 text-center py-8">Sin productos en esta categoría</p>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {products.map(product => (
              <button key={product.id} onClick={() => onAddProduct(product)}
                className="rounded-xl border border-milk-200/90 bg-white p-2.5 text-left hover:border-cocoa-300 hover:shadow-md hover:shadow-cocoa-900/10 hover:-translate-y-0.5 active:scale-95 flex flex-col transition-all duration-150">
                <div className="flex items-center justify-center rounded-lg bg-gradient-to-br from-milk-100 to-milk-200 mb-1.5 h-12"><span className="text-xl">🥛</span></div>
                <h3 className="text-xs font-medium text-cocoa-900 leading-tight line-clamp-2">{product.name}</h3>
                <p className="text-xs font-bold text-cocoa-600 mt-0.5">{formatCurrency(Number(product.price))}</p>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function TableModal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="modal-overlay p-2 sm:p-4" onClick={(e) => e.stopPropagation()}>
      <div className="w-full max-w-5xl h-[90vh] sm:h-[85vh] modal-content flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-milk-200/70 px-6 py-4 shrink-0 bg-gradient-to-r from-milk-50/60 to-transparent rounded-t-3xl">
          <h2 className="text-base font-semibold text-cocoa-900 flex items-center gap-2.5">
            <span className="h-5 w-1 rounded-full bg-gradient-to-b from-cocoa-500 to-cocoa-700" />
            {title}
          </h2>
          <button onClick={onClose} className="btn-ghost p-1.5 rounded-xl hover:bg-milk-100"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          {children}
        </div>
      </div>
    </div>
  );
}
