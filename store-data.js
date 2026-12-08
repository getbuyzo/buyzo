
/* BUYZO Shared Demo Product Database */
(function () {
  const KEY = "buyzo_demo_products_v1";

  const defaults = [
    {id:1,name:"Classic Cotton T-Shirt",category:"Fashion",price:399,old:699,emoji:"👕",color:"f8e8ed",desc:"Comfortable everyday style",supplier:"Demo Supplier A",active:true},
    {id:2,name:"Casual Sneakers",category:"Fashion",price:899,old:1299,emoji:"👟",color:"e8edf8",desc:"Modern everyday footwear",supplier:"Demo Supplier B",active:true},
    {id:3,name:"Smart Fitness Watch",category:"Electronics",price:1199,old:1999,emoji:"⌚",color:"e8eef4",desc:"Smart lifestyle accessory",supplier:"Demo Supplier C",active:true},
    {id:4,name:"Wireless Earbuds",category:"Electronics",price:799,old:1299,emoji:"🎧",color:"eee8f5",desc:"Wireless audio experience",supplier:"Demo Supplier A",active:true},
    {id:5,name:"Minimal Desk Lamp",category:"Home",price:549,old:799,emoji:"💡",color:"f5eee2",desc:"Modern home lighting",supplier:"Demo Supplier B",active:true},
    {id:6,name:"Kitchen Storage Set",category:"Home",price:299,old:499,emoji:"🍱",color:"eaf2e9",desc:"Organise your kitchen",supplier:"Demo Supplier A",active:true},
    {id:7,name:"Skincare Essentials",category:"Beauty",price:499,old:799,emoji:"🧴",color:"f8eaf0",desc:"Daily skincare collection",supplier:"Demo Supplier C",active:true},
    {id:8,name:"Makeup Essentials",category:"Beauty",price:349,old:599,emoji:"💄",color:"f7e6eb",desc:"Beauty essentials set",supplier:"Demo Supplier B",active:true},
    {id:9,name:"Monster Truck Toy",category:"Toys",price:649,old:999,emoji:"🚙",color:"e9edf7",desc:"Monster truck toy collection",supplier:"Demo Supplier A",active:true},
    {id:10,name:"Building Blocks Set",category:"Toys",price:449,old:699,emoji:"🧩",color:"f4eee1",desc:"Creative building fun",supplier:"Demo Supplier C",active:true}
  ];

  function getProducts() {
    try {
      const saved = localStorage.getItem(KEY);
      return saved ? JSON.parse(saved) : defaults.map(p => ({...p}));
    } catch (e) {
      return defaults.map(p => ({...p}));
    }
  }

  function saveProducts(items) {
    localStorage.setItem(KEY, JSON.stringify(items));
  }

  window.BUYZOStore = { getProducts, saveProducts };
})();
