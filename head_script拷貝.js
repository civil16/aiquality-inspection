
        let uploadedImage = null;
        let apiKey = null;
        let currentInspectionType = 'rebar';
        let inspectionTypesData = null;

        // 安全的HTML渲染函數 - 防止XSS攻擊
        function sanitizeHTML(str) {
            const div = document.createElement('div');
            div.textContent = str;
            return div.innerHTML;
        }

        // 安全的HTML設置函數
        function safeSetInnerHTML(element, html) {
            // 清理所有內容
            element.innerHTML = '';
            // 如果是空字符串，直接返回
            if (!html) return;
            // 創建臨時元素來解析HTML
            const temp = document.createElement('div');
            temp.innerHTML = html;
            // 移動所有子節點到目標元素
            while (temp.firstChild) {
                element.appendChild(temp.firstChild);
            }
        }

        // 輸入驗證函數
        function validateInput(input, type = 'text') {
            if (!input || typeof input !== 'string') return false;
            
            switch (type) {
                case 'apiKey':
                    return /^sk-ant-api03-[A-Za-z0-9_-]+$/.test(input.trim());
                case 'filename':
                    return /^[a-zA-Z0-9\u4e00-\u9fff\s\-_\.]+$/.test(input.trim());
                case 'text':
                    return input.trim().length > 0 && input.trim().length < 1000;
                default:
                    return true;
            }
        }

        // 載入檢查類型數據
        async function loadInspectionTypes() {
            try {
                const response = await fetch('/api/inspection-types');
                inspectionTypesData = await response.json();
                renderTypeButtons();
                loadInspectionItems(currentInspectionType);
            } catch (error) {
                console.error('載入檢查類型失敗:', error);
                // 使用預設數據
                inspectionTypesData = {
                    inspectionTypes: {
                        rebar: {
                            name: "鋼筋工程檢查",
                            items: []
                        }
                    },
                    currentType: "rebar"
                };
            }
        }

        // 渲染檢查類型按鈕
        function renderTypeButtons() {
            const container = document.getElementById('typeButtons');
            container.innerHTML = '';
            
            Object.keys(inspectionTypesData.inspectionTypes).forEach(typeId => {
                const type = inspectionTypesData.inspectionTypes[typeId];
                
                const buttonContainer = document.createElement('div');
                buttonContainer.className = 'type-btn-container';
                
                const button = document.createElement('button');
                button.className = `type-btn ${typeId === currentInspectionType ? 'active' : ''}`;
                button.textContent = type.name;
                button.onclick = () => switchInspectionType(typeId);
                
                // 為非預設類型添加編輯和刪除按鈕
                if (typeId !== 'rebar') {
                    const actionsDiv = document.createElement('div');
                    actionsDiv.className = 'type-btn-actions';
                    
                    const editBtn = document.createElement('button');
                    editBtn.className = 'action-btn edit-btn';
                    editBtn.textContent = '✏️';
                    editBtn.title = '編輯檢查項目';
                    editBtn.onclick = (e) => {
                        e.stopPropagation();
                        openEditModal(typeId);
                    };
                    
                    const deleteBtn = document.createElement('button');
                    deleteBtn.className = 'action-btn delete-btn';
                    deleteBtn.textContent = '🗑️';
                    deleteBtn.title = '刪除檢查類型';
                    deleteBtn.onclick = (e) => {
                        e.stopPropagation();
                        deleteInspectionType(typeId);
                    };
                    
                    actionsDiv.appendChild(editBtn);
                    actionsDiv.appendChild(deleteBtn);
                    buttonContainer.appendChild(actionsDiv);
                }
                
                buttonContainer.appendChild(button);
                container.appendChild(buttonContainer);
            });
        }

        // 切換檢查類型
        function switchInspectionType(typeId) {
            currentInspectionType = typeId;
            renderTypeButtons();
            loadInspectionItems(typeId);
            
            // 更新上傳提示文字
            const uploadText = document.querySelector('.upload-text');
            const typeName = inspectionTypesData.inspectionTypes[typeId].name;
            uploadText.textContent = `點擊上傳${typeName}照片`;
            
            // 更新分析標題
            const analysisTitle = document.getElementById('analysisTitle');
            analysisTitle.innerHTML = `📋 ${typeName} - 檢查項目 <span style="font-size: 0.8rem; color: #6c757d;">• AI將自動識別相關項目</span>`;
        }

        // 載入檢查項目
        function loadInspectionItems(typeId) {
            const container = document.getElementById('inspectionItems');
            const items = inspectionTypesData.inspectionTypes[typeId].items;
            
            container.innerHTML = '';
            items.forEach(item => {
                const div = document.createElement('div');
                div.className = 'inspection-item';
                div.dataset.item = item.name;
                div.innerHTML = `
                    <div class="item-name">${item.icon} ${item.name}</div>
                    <div class="item-standard">${item.standard}</div>
                `;
                container.appendChild(div);
            });
        }

        // 處理檢查表上傳
        document.addEventListener('DOMContentLoaded', function() {
            loadInspectionTypes();
            
            // 檢查是否已有API密鑰，如果有就自動儲存
            const apiKeyInput = document.getElementById('apiKey');
            if (apiKeyInput.value.trim()) {
                setTimeout(() => saveApiKey(), 100);
            }
            
            document.getElementById('checklistInput').addEventListener('change', async function(e) {
                const file = e.target.files[0];
                const nameInput = document.getElementById('checklistName');
                const statusDiv = document.getElementById('checklistStatus');
                
                if (!file) return;
                
                if (!apiKey) {
                    showChecklistStatus('❌ 請先設定API密鑰', 'error');
                    return;
                }
                
                const checklistName = nameInput.value.trim() || '自訂檢查項目';
                
                statusDiv.style.color = 'white';
                statusDiv.textContent = '🔄 正在解析檢查表...';
                
                try {
                    const reader = new FileReader();
                    reader.onload = async function(e) {
                        const base64Data = e.target.result.split(',')[1];
                        const imageHeader = e.target.result.split(',')[0];
                        let mediaType = 'image/jpeg';
                        if (imageHeader.includes('png')) mediaType = 'image/png';
                        else if (imageHeader.includes('gif')) mediaType = 'image/gif';
                        else if (imageHeader.includes('webp')) mediaType = 'image/webp';
                        
                        const response = await fetch('/api/parse-checklist', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                apiKey: apiKey,
                                imageData: { base64Data, mediaType },
                                checklistName: checklistName
                            })
                        });
                        
                        const result = await response.json();
                        
                        if (result.error) {
                            throw new Error(result.error);
                        }
                        
                        // 解析Claude的回應
                        const parsedData = JSON.parse(result.content[0].text);
                        
                        // 生成新的檢查類型ID
                        const newTypeId = 'custom_' + Date.now();
                        
                        // 添加到檢查類型數據
                        inspectionTypesData.inspectionTypes[newTypeId] = {
                            name: parsedData.name,
                            description: parsedData.description,
                            createdDate: new Date().toISOString().split('T')[0],
                            items: parsedData.items
                        };
                        
                        // 保存到服務器
                        await fetch('/api/inspection-types', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(inspectionTypesData)
                        });
                        
                        // 更新界面
                        renderTypeButtons();
                        switchInspectionType(newTypeId);
                        
                        showChecklistStatus(`✅ 成功新增「${parsedData.name}」檢查類型，包含 ${parsedData.items.length} 個檢查項目`, 'success');
                        nameInput.value = '';
                    };
                    reader.readAsDataURL(file);
                    
                } catch (error) {
                    console.error('解析檢查表錯誤:', error);
                    showChecklistStatus(`❌ 解析失敗: ${error.message}`, 'error');
                }
            });
        });

        function showChecklistStatus(message, type) {
            const statusDiv = document.getElementById('checklistStatus');
            statusDiv.textContent = message;
            statusDiv.style.color = type === 'success' ? '#28a745' : type === 'error' ? '#dc3545' : 'white';
        }

        // 刪除檢查類型
        async function deleteInspectionType(typeId) {
            const type = inspectionTypesData.inspectionTypes[typeId];
            if (!confirm(`確定要刪除「${type.name}」檢查類型嗎？此操作無法復原。`)) {
                return;
            }

            try {
                const response = await fetch(`/api/inspection-types/${typeId}`, {
                    method: 'DELETE'
                });

                const result = await response.json();

                if (result.success) {
                    delete inspectionTypesData.inspectionTypes[typeId];
                    
                    // 如果刪除的是當前類型，切換到鋼筋檢查
                    if (currentInspectionType === typeId) {
                        switchInspectionType('rebar');
                    }
                    
                    renderTypeButtons();
                    alert('✅ 檢查類型已刪除');
                } else {
                    alert('❌ 刪除失敗: ' + result.error);
                }
            } catch (error) {
                console.error('刪除檢查類型錯誤:', error);
                alert('❌ 刪除失敗: ' + error.message);
            }
        }

        // 編輯相關變數
        let editingTypeId = null;
        let editingItems = [];

        // 開啟編輯模態
        function openEditModal(typeId) {
            editingTypeId = typeId;
            const type = inspectionTypesData.inspectionTypes[typeId];
            editingItems = JSON.parse(JSON.stringify(type.items)); // 深拷貝
            
            document.getElementById('editModalTitle').textContent = `編輯「${type.name}」檢查項目`;
            renderEditItems();
            document.getElementById('editModal').style.display = 'block';
        }

        // 渲染編輯項目
        function renderEditItems() {
            const container = document.getElementById('editItemsContainer');
            container.innerHTML = '';

            editingItems.forEach((item, index) => {
                const div = document.createElement('div');
                div.className = 'edit-item';
                div.innerHTML = `
                    <div class="edit-item-header">
                        <strong>檢查項目 ${index + 1}</strong>
                        <button class="action-btn delete-btn" onclick="removeEditItem(${index})" title="刪除此項目">🗑️</button>
                    </div>
                    <input type="text" placeholder="項目名稱" value="${item.name}" onchange="updateEditItem(${index}, 'name', this.value)">
                    <input type="text" placeholder="圖標 (例如: 🔧)" value="${item.icon}" onchange="updateEditItem(${index}, 'icon', this.value)">
                    <textarea placeholder="檢查標準" onchange="updateEditItem(${index}, 'standard', this.value)">${item.standard}</textarea>
                `;
                container.appendChild(div);
            });
        }

        // 新增檢查項目
        function addNewItem() {
            editingItems.push({
                name: '',
                icon: '🔧',
                standard: ''
            });
            renderEditItems();
        }

        // 更新編輯項目
        function updateEditItem(index, field, value) {
            editingItems[index][field] = value;
        }

        // 移除編輯項目
        function removeEditItem(index) {
            if (confirm('確定要刪除這個檢查項目嗎？')) {
                editingItems.splice(index, 1);
                renderEditItems();
            }
        }

        // 儲存編輯的項目
        async function saveEditedItems() {
            // 驗證數據
            for (let i = 0; i < editingItems.length; i++) {
                const item = editingItems[i];
                if (!item.name.trim() || !item.standard.trim()) {
                    alert(`請填寫完整第 ${i + 1} 個檢查項目的名稱和標準`);
                    return;
                }
            }

            try {
                // 更新本地數據
                inspectionTypesData.inspectionTypes[editingTypeId].items = editingItems;

                // 保存到服務器
                const response = await fetch('/api/inspection-types', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(inspectionTypesData)
                });

                const result = await response.json();

                if (result.success) {
                    // 更新界面
                    if (currentInspectionType === editingTypeId) {
                        loadInspectionItems(editingTypeId);
                    }
                    
                    closeEditModal();
                    alert('✅ 檢查項目已更新');
                } else {
                    alert('❌ 儲存失敗: ' + result.error);
                }
            } catch (error) {
                console.error('儲存編輯項目錯誤:', error);
                alert('❌ 儲存失敗: ' + error.message);
            }
        }

        // 關閉編輯模態
        function closeEditModal() {
            document.getElementById('editModal').style.display = 'none';
            editingTypeId = null;
            editingItems = [];
        }

        // 點擊模態背景關閉
        document.getElementById('editModal').addEventListener('click', function(e) {
            if (e.target === this) {
                closeEditModal();
            }
        });

        // 切換API設定區域顯示/隱藏
        function toggleApiSection() {
            const apiSection = document.getElementById('apiSection');
            const apiContent = document.getElementById('apiContent');
            const apiToggle = document.getElementById('apiToggle');
            
            const isCollapsed = apiContent.classList.contains('collapsed');
            
            if (isCollapsed) {
                // 展開
                apiSection.classList.remove('collapsed');
                apiContent.classList.remove('collapsed');
                apiToggle.textContent = '🔼';
                apiToggle.style.transform = 'rotate(180deg)';
            } else {
                // 收起
                apiSection.classList.add('collapsed');
                apiContent.classList.add('collapsed');
                apiToggle.textContent = '🔽';
                apiToggle.style.transform = 'rotate(0deg)';
            }
        }



        // 儲存API密鑰
        function saveApiKey() {
            const keyInput = document.getElementById('apiKey');
            const key = keyInput.value.trim();
            const statusDiv = document.getElementById('apiStatus');
            
            if (!key) {
                showApiStatus('請輸入API密鑰', 'error');
                return;
            }
            
            if (!validateInput(key, 'apiKey')) {
                showApiStatus('API密鑰格式不正確，應以 sk-ant-api03- 開頭且包含有效字符', 'error');
                return;
            }
            
            apiKey = key;
            showApiStatus('✅ API密鑰已儲存，可以開始使用AI分析功能', 'success');
            updateAnalyzeButton();
        }

        function showApiStatus(message, type) {
            const statusDiv = document.getElementById('apiStatus');
            statusDiv.textContent = message;
            statusDiv.className = `api-status ${type}`;
            statusDiv.style.display = 'block';
        }

        function updateAnalyzeButton() {
            const btn = document.getElementById('analyzeBtn');
            if (uploadedImage && apiKey) {
                btn.disabled = false;
                btn.textContent = '🔍 AI缺失檢查';
            } else {
                btn.disabled = true;
                if (!apiKey) {
                    btn.textContent = '請先設定API密鑰';
                } else if (!uploadedImage) {
                    btn.textContent = '請先上傳照片';
                }
            }
        }

        // 處理文件上傳
        document.getElementById('fileInput').addEventListener('change', function(e) {
            const file = e.target.files[0];
            if (file) {
                const reader = new FileReader();
                reader.onload = function(e) {
                    uploadedImage = e.target.result;
                    document.getElementById('previewImage').src = uploadedImage;
                    const previewSection = document.getElementById('previewSection');
                    previewSection.classList.add('show');
                    updateAnalyzeButton();
                };
                reader.readAsDataURL(file);
            }
        });

        // AI分析功能
        async function analyzeImageWithAI() {
            if (!uploadedImage || !apiKey) {
                alert('請先上傳照片並設定API密鑰');
                return;
            }

            // 顯示載入動畫
            document.getElementById('loading').style.display = 'block';
            document.getElementById('resultSection').style.display = 'none';
            document.getElementById('analyzeBtn').disabled = true;

            try {
                // 提取base64數據
                const base64Data = uploadedImage.split(',')[1];
                
                // 檢測MIME類型
                const imageHeader = uploadedImage.split(',')[0];
                let mediaType = 'image/jpeg';
                if (imageHeader.includes('png')) mediaType = 'image/png';
                else if (imageHeader.includes('gif')) mediaType = 'image/gif';
                else if (imageHeader.includes('webp')) mediaType = 'image/webp';

                // 使用本地代理服務器避免CORS問題
                const xhr = new XMLHttpRequest();
                xhr.open('POST', '/api/anthropic', true);
                xhr.setRequestHeader('Content-Type', 'application/json');

                // 創建Promise來處理XMLHttpRequest
                const response = await new Promise((resolve, reject) => {
                    xhr.onreadystatechange = function() {
                        if (xhr.readyState === 4) {
                            if (xhr.status >= 200 && xhr.status < 300) {
                                try {
                                    const responseData = JSON.parse(xhr.responseText);
                                    resolve(responseData);
                                } catch (e) {
                                    reject(new Error('JSON解析錯誤: ' + e.message));
                                }
                            } else {
                                reject(new Error(`HTTP ${xhr.status}: ${xhr.responseText}`));
                            }
                        }
                    };

                    xhr.onerror = function() {
                        reject(new Error('網路請求失敗'));
                    };

                    xhr.ontimeout = function() {
                        reject(new Error('請求超時'));
                    };

                    // 設置超時時間
                    xhr.timeout = 60000; // 60秒

                    // 動態構建檢查標準文字
                    const currentType = inspectionTypesData.inspectionTypes[currentInspectionType];
                    let checklistText = `【檢查項目及標準】\n`;
                    currentType.items.forEach((item, index) => {
                        checklistText += `${index + 1}. ${item.name}：${item.standard}\n`;
                    });

                    // 構建請求數據
                    const requestData = {
                        "model": "claude-3-7-sonnet-20250219",
                        "max_tokens": 1500,
                        "messages": [
                            {
                                "role": "user",
                                "content": [
                                    {
                                        "type": "text",
                                        "text": `請你作為嚴格的${currentType.name}品質檢查員，執行詳細的缺失檢查任務。這是一個【缺失識別專用工具】，上傳的照片一定存在缺失問題，你的任務是找出照片中不符合標準的問題點。

【可用檢查項目及標準】
${checklistText}

【重要前提】
- 上傳的照片一定有缺失或不符合標準的地方
- 絕對不能回報「沒有問題」或「完全符合標準」
- 必須以挑剔且嚴格的標準來檢查
- 即使是輕微的瑕疵也必須指出並視為缺失

【智能檢查流程】
📋 **第一階段：照片內容分析**
1. 仔細觀察照片，識別以下要素：
   - 工程類型：鋼筋工程/模板工程/混凝土工程等
   - 施工階段：準備階段/施工中/完成階段
   - 可見元素：具體的構件、材料、工具、人員等
   - 拍攝角度：正面/側面/俯視/仰視等視角信息

🎯 **第二階段：智能項目選擇**
基於照片內容，使用以下決策邏輯選擇2-3個最相關的檢查項目：

**如果照片顯示鋼筋相關內容：**
- 看到鋼筋綁紮 → 重點檢查「鋼筋間距」「綁紮固定」
- 看到鋼筋搭接 → 重點檢查「搭接長度」「搭接位置」
- 看到鋼筋表面 → 重點檢查「鋼筋表面處理」「鋼筋儲存」
- 看到保護層 → 重點檢查「鋼筋保護層」

**如果照片顯示模板相關內容：**
- 看到模板安裝 → 重點檢查「模板位置」「垂直精度」
- 看到支撐系統 → 重點檢查「模板斜撐」「緊結器」
- 看到模板接縫 → 重點檢查「模板精度」「清潔孔」

**如果照片顯示混凝土相關內容：**
- 看到澆置過程 → 重點檢查「澆置順序」「振動作業」
- 看到混凝土表面 → 重點檢查「表面質量」「養護措施」
- 看到試體製作 → 重點檢查「試體製作」「材料檢測」

**選擇標準：**
- 必須說明為什麼選擇這些項目
- 項目必須與照片可見內容直接相關
- 優先選擇可以明確觀察和測量的項目

📊 **第三階段：標準對照檢查**
對每個選定的檢查項目，執行以下標準化檢查：

1. **標準明確化**：清楚說明該項目的具體標準要求
2. **實際觀察**：詳細描述照片中該項目的實際狀況
3. **偏差分析**：對比標準與實際，識別具體偏差
4. **量化評估**：盡可能提供數值化的偏差描述

🔍 **第四階段：系統化缺失識別**
必須找出具體的缺失問題，包括但不限於：
- 尺寸偏差、位置偏移（提供具體數值或範圍）
- 施工不當、工藝缺陷（描述具體問題）
- 材料瑕疵、表面問題（指出具體位置）
- 安全隱患、潛在風險（評估風險等級）
- 不符合規範的細節（說明違反的具體規範）

【檢查重點】
- 仔細觀察每個細節，不放過任何瑕疵
- 對比標準要求，找出偏差和不足
- 考慮長期使用可能產生的問題
- 從安全性、耐久性、美觀性等多角度檢查

請嚴格按照以下格式回應：

**主要檢查項目：**[說明選擇的2-3個檢查項目，並解釋選擇理由]

**照片內容分析：**[詳細描述照片中的工程配置、施工狀況和可見細節]

**標準對照檢查：**
[對每個選定項目進行標準對照]
- 項目1：[項目名稱] 
  * 標準要求：[具體標準]
  * 實際觀察：[照片中的實際情況]
  * 偏差分析：[標準與實際的差異]

**發現的缺失：**[必須列出具體的缺失問題，包括：問題位置、與標準的偏差、嚴重程度評估。不允許說沒有問題]

**改善建議：**[針對每個發現的缺失提供具體的改善措施和預防方法]

**整體評估：**[評估缺失的影響程度和建議的處理優先級，必須包含需要改善的結論]

記住：這是專業的缺失檢查工具，任何工程照片都存在可以改善的地方，必須以最嚴格的標準找出這些缺失。`
                                    },
                                    {
                                        "type": "image",
                                        "source": {
                                            "type": "base64",
                                            "media_type": mediaType,
                                            "data": base64Data
                                        }
                                    }
                                ]
                            }
                        ]
                    };

                    // 發送到代理服務器
                    const proxyData = {
                        apiKey: apiKey,
                        requestData: requestData
                    };

                    // 發送請求
                    xhr.send(JSON.stringify(proxyData));
                });

                // 檢查API錯誤
                if (response.error) {
                    console.error('🚨 API錯誤:', response.error);
                    throw new Error(`API錯誤: ${response.error.message || JSON.stringify(response.error)}`);
                }

                // 檢查回應格式
                if (!response.content || !response.content[0] || !response.content[0].text) {
                    console.error('🚨 API回應格式異常:', response);
                    throw new Error('API回應格式異常: ' + JSON.stringify(response));
                }

                const analysisResult = response.content[0].text;
                console.log('✅ 成功獲取AI分析結果，長度:', analysisResult.length);
                
                // 在顯示結果前檢查內容
                if (analysisResult.length < 50) {
                    console.warn('⚠️ AI回應內容過短，可能存在問題');
                }
                
                displayAIResult(analysisResult);

            } catch (error) {
                console.error('AI分析錯誤:', error);
                
                let errorMessage = error.message;
                let suggestions = [];
                
                // 根據錯誤類型提供具體建議
                if (errorMessage.includes('DataCloneError')) {
                    errorMessage = '瀏覽器資料處理限制';
                    suggestions = ['請嘗試使用不同瀏覽器（Chrome、Firefox、Safari）', '清除瀏覽器快取後重試', '使用較小的圖片檔案（建議小於5MB）'];
                } else if (errorMessage.includes('401') || errorMessage.includes('authentication')) {
                    errorMessage = 'API密鑰驗證失敗';
                    suggestions = ['檢查API密鑰是否正確', '確認密鑰以 sk-ant-api03- 開頭', '檢查密鑰是否已過期'];
                } else if (errorMessage.includes('403')) {
                    errorMessage = 'API訪問權限被拒絕';
                    suggestions = ['檢查API密鑰權限設定', '確認帳戶狀態正常'];
                } else if (errorMessage.includes('429')) {
                    errorMessage = 'API請求頻率限制';
                    suggestions = ['請等待幾分鐘後再試', '檢查API使用配額'];
                } else if (errorMessage.includes('500') || errorMessage.includes('502') || errorMessage.includes('503')) {
                    errorMessage = 'Anthropic服務器暫時無法使用';
                    suggestions = ['請稍後再試', '檢查Anthropic服務狀態'];
                } else if (errorMessage.includes('網路') || errorMessage.includes('超時')) {
                    errorMessage = '網路連線問題';
                    suggestions = ['檢查網路連線', '嘗試重新整理頁面', '確認防火牆設定'];
                } else if (errorMessage.includes('JSON')) {
                    errorMessage = 'API回應解析錯誤';
                    suggestions = ['重新嘗試分析', '檢查網路連線狀況'];
                } else {
                    suggestions = ['重新上傳照片', '檢查API設定', '稍後再試', '嘗試使用不同瀏覽器'];
                }

                document.getElementById('resultContent').innerHTML = `
                    <div style="color: #dc3545;">
                        <strong>❌ 分析失敗</strong><br>
                        <strong>錯誤：</strong>${errorMessage}<br><br>
                        <strong>建議解決方法：</strong>
                        <ul style="margin-left: 20px; margin-top: 10px;">
                            ${suggestions.map(s => `<li>${s}</li>`).join('')}
                        </ul>
                        <div style="margin-top: 15px; padding: 10px; background: #fff3cd; border-radius: 5px; border-left: 4px solid #ffc107;">
                            <strong>💡 提示：</strong> 這個錯誤通常與瀏覽器限制有關，嘗試使用最新版本的Chrome或Firefox瀏覽器
                        </div>
                        <div style="margin-top: 10px; padding: 10px; background: #e3f2fd; border-radius: 5px; border-left: 4px solid #2196f3;">
                            <strong>🔧 替代方案：</strong> 您也可以手動選擇檢查項目來記錄發現的問題
                        </div>
                    </div>
                `;
                document.getElementById('resultSection').style.display = 'block';
            } finally {
                document.getElementById('loading').style.display = 'none';
                document.getElementById('analyzeBtn').disabled = false;
            }
        }

        function displayAIResult(analysisText) {
            console.log('🔍 原始AI回應:', analysisText); // 增強調試輸出
            console.log('📏 回應長度:', analysisText.length);
            
            // 移除markdown格式的函數
            function removeMarkdown(text) {
                return text.replace(/\*\*(.*?)\*\*/g, '$1')
                          .replace(/\*(.*?)\*/g, '$1')
                          .replace(/__(.*?)__/g, '$1')
                          .replace(/_(.*?)_/g, '$1')
                          .trim();
            }
            
            // 改進的解析邏輯 - 使用正則表達式和更靈活的匹配
            function extractSection(text, sectionName) {
                console.log(`🎯 嘗試提取段落: ${sectionName}`);
                
                // 支持多種格式的標題匹配
                const patterns = [
                    new RegExp(`\\*\\*${sectionName}[：:]\\*\\*([\\s\\S]*?)(?=\\*\\*[^\\*]+[：:]\\*\\*|$)`, 'i'),
                    new RegExp(`${sectionName}[：:]([\\s\\S]*?)(?=\\n[^\\n]*[：:]|$)`, 'i'),
                    new RegExp(`\\*\\*${sectionName}\\*\\*([\\s\\S]*?)(?=\\*\\*[^\\*]+\\*\\*|$)`, 'i')
                ];
                
                for (let i = 0; i < patterns.length; i++) {
                    const match = text.match(patterns[i]);
                    if (match && match[1]) {
                        const extracted = removeMarkdown(match[1].trim());
                        console.log(`✅ 使用模式${i+1}成功提取 ${sectionName}:`, extracted.substring(0, 50) + '...');
                        return extracted;
                    }
                }
                console.log(`❌ 無法提取 ${sectionName}`);
                return '';
            }
            
            // 提取各個段落
            let mainItem = extractSection(analysisText, '主要檢查項目');
            let photoDescription = extractSection(analysisText, '照片描述');
            let photoAnalysis = extractSection(analysisText, '照片內容分析');
            let standardCheck = extractSection(analysisText, '標準對照檢查');
            let defects = extractSection(analysisText, '發現的缺失');
            let suggestions = extractSection(analysisText, '改善建議');
            let overallAssessment = extractSection(analysisText, '整體評估');
            
            // 如果主要方法失敗，使用備用解析邏輯
            if (!mainItem || !defects) {
                console.log('🔄 主要解析失敗，啟動備用邏輯');
                
                const lines = analysisText.split('\n');
                let currentSection = '';
                
                for (let line of lines) {
                    line = line.trim();
                    if (!line) continue;
                    
                    const cleanLine = removeMarkdown(line);
                    
                    if (cleanLine.includes('主要檢查項目') || cleanLine.includes('檢查項目')) {
                        currentSection = 'item';
                        // 提取冒號後的內容，支持多種分隔符
                        const parts = cleanLine.split(/[：:]/);
                        if (parts.length > 1 && parts[1].trim()) {
                            mainItem = parts[1].trim();
                            console.log('🎯 備用邏輯找到主要檢查項目:', mainItem);
                        }
                        continue;
                    }
                    
                    if (cleanLine.includes('發現的缺失') || cleanLine.includes('缺失')) {
                        currentSection = 'defects';
                        const parts = cleanLine.split(/[：:]/);
                        if (parts.length > 1 && parts[1].trim()) {
                            defects = parts[1].trim();
                            console.log('⚠️ 備用邏輯找到缺失:', defects.substring(0, 50) + '...');
                        }
                        continue;
                    }
                    
                    // 如果在相關段落且還沒有內容，繼續讀取
                    if (currentSection === 'item' && !mainItem && line.length > 0) {
                        mainItem = cleanLine;
                        console.log('🎯 延續讀取找到主要檢查項目:', mainItem);
                        currentSection = '';
                    }
                    
                    if (currentSection === 'defects' && defects.length < 20 && line.length > 0) {
                        defects += (defects ? '\n' : '') + cleanLine;
                        console.log('⚠️ 延續讀取缺失內容');
                    }
                }
            }
            
            // 最後的回退邏輯 - 從全文中提取關鍵信息
            if (!mainItem || !defects) {
                console.log('🆘 啟動最終回退邏輯');
                
                // 查找可能的檢查項目關鍵詞
                const itemKeywords = ['鋼筋間距', '綁紮固定', '搭接長度', '搭接位置', '鋼筋保護層', '鋼筋表面處理', '模板位置', '垂直精度', '澆置順序', '振動作業'];
                const foundItems = itemKeywords.filter(keyword => analysisText.includes(keyword));
                
                if (!mainItem && foundItems.length > 0) {
                    mainItem = foundItems.slice(0, 2).join('、');
                    console.log('🎯 關鍵詞匹配找到檢查項目:', mainItem);
                }
                
                // 如果沒有缺失內容，但有分析內容，從中提取
                if (!defects && analysisText.length > 100) {
                    const sentences = analysisText.split(/[。！？\n]/).filter(s => s.length > 10);
                    const defectSentences = sentences.filter(s => 
                        s.includes('不符合') || s.includes('偏差') || s.includes('問題') || 
                        s.includes('缺失') || s.includes('需要') || s.includes('建議') ||
                        s.includes('不足') || s.includes('錯誤') || s.includes('改善')
                    );
                    
                    if (defectSentences.length > 0) {
                        defects = defectSentences.slice(0, 3).join('。');
                        console.log('⚠️ 句子分析找到缺失:', defects.substring(0, 50) + '...');
                    }
                }
            }
            
            // 確保有基本內容
            if (!mainItem) {
                mainItem = '系統正在分析檢查項目（請檢查AI回應格式）';
                console.log('❌ 未能提取主要檢查項目，使用預設值');
            }
            if (!defects) {
                defects = 'AI正在進行詳細的缺失分析，請稍候...（解析可能遇到格式問題）';
                console.log('❌ 未能提取缺失內容，使用預設值');
            }
            
            // 記錄最終提取結果
            console.log('📊 最終提取結果:');
            console.log('主要檢查項目:', mainItem);
            console.log('照片內容分析:', photoAnalysis ? '已提取' : '未提取');
            console.log('標準對照檢查:', standardCheck ? '已提取' : '未提取');
            console.log('發現的缺失:', defects ? '已提取' : '未提取');
            console.log('改善建議:', suggestions ? '已提取' : '未提取');
            console.log('整體評估:', overallAssessment ? '已提取' : '未提取');

            // 高亮相關的檢查項目
            document.querySelectorAll('.inspection-item').forEach(item => {
                item.classList.remove('selected', 'defect');
                const itemName = item.dataset.item;
                
                // 更強大的匹配邏輯
                const allContent = `${mainItem} ${photoAnalysis} ${standardCheck} ${defects}`;
                const isItemMentioned = itemName && (
                    allContent.includes(itemName) || 
                    itemName.includes(mainItem.replace(/\d+\.\s*/, '').replace(/、/g, '')) ||
                    // 處理項目名稱的部分匹配
                    mainItem.split(/[、，,]/).some(part => 
                        part.trim().includes(itemName) || itemName.includes(part.trim())
                    )
                );
                
                if (isItemMentioned) {
                    // 根據是否有缺失來決定高亮顏色
                    if (defects && defects.length > 5 && !defects.includes('沒有問題') && !defects.includes('完全符合')) {
                        item.classList.add('defect');
                    } else {
                        item.classList.add('selected');
                    }
                }
            });

                         // 判斷整體狀況 - 由於這是缺失檢查工具，預設應該有發現問題
             const hasIssues = defects && defects.length > 10 && !defects.includes('無任何問題') && !defects.includes('完全符合');
             const statusIcon = '⚠️'; // 缺失檢查工具預設使用警告圖標
             const statusColor = '#fff3cd'; // 使用警告色調
             const statusBorder = '#ffc107';

            // 顯示結果
            const resultHTML = `
                <div style="margin-bottom: 20px;">
                    <div style="background: #e3f2fd; padding: 15px; border-radius: 10px; margin-bottom: 15px;">
                        <strong>🎯 主要檢查項目：</strong>${mainItem || '未明確識別'}
                    </div>
                    
                    ${photoAnalysis ? `
                    <div style="background: #f3e5f5; padding: 15px; border-radius: 10px; margin-bottom: 15px;">
                        <strong>📸 照片內容分析：</strong><br>
                        <div style="margin-top: 10px; white-space: pre-line; line-height: 1.5;">${photoAnalysis}</div>
                    </div>
                    ` : ''}
                    
                    ${photoDescription ? `
                    <div style="background: #f3e5f5; padding: 15px; border-radius: 10px; margin-bottom: 15px;">
                        <strong>📸 照片描述：</strong><br>
                        <div style="margin-top: 10px; white-space: pre-line; line-height: 1.5;">${photoDescription}</div>
                    </div>
                    ` : ''}
                    
                    ${standardCheck ? `
                    <div style="background: #f0f8ff; padding: 15px; border-radius: 10px; margin-bottom: 15px;">
                        <strong>📊 標準對照檢查：</strong><br>
                        <div style="margin-top: 10px; white-space: pre-line; line-height: 1.5;">${standardCheck}</div>
                    </div>
                    ` : ''}
                    
                    <div style="background: ${statusColor}; padding: 15px; border-radius: 10px; margin-bottom: 15px; border-left: 4px solid ${statusBorder};">
                        <strong>${statusIcon} 發現的缺失：</strong><br>
                        <div style="margin-top: 10px; white-space: pre-line; line-height: 1.5; color: #856404;">${defects || '正在進行詳細檢查...'}</div>
                    </div>
                    
                    <div style="background: #e8f5e8; padding: 15px; border-radius: 10px; margin-bottom: 15px;">
                        <strong>💡 改善建議：</strong><br>
                        <div style="margin-top: 10px; white-space: pre-line; line-height: 1.5;">${suggestions || '請參考相關規範'}</div>
                    </div>

                    ${overallAssessment ? `
                    <div style="background: #fff3e0; padding: 15px; border-radius: 10px; margin-bottom: 15px; border-left: 4px solid #ff9800;">
                        <strong>📊 整體評估：</strong><br>
                        <div style="margin-top: 10px; white-space: pre-line; line-height: 1.5;">${overallAssessment}</div>
                    </div>
                    ` : ''}
                </div>
                
                <div style="background: #f0f8ff; padding: 15px; border-radius: 8px; border-left: 4px solid #2196f3; font-size: 0.9rem;">
                    <strong>🤖 AI缺失檢查說明：</strong> 此缺失檢查結果由Claude AI基於嚴格的工程標準產生，採用挑剔的檢查方式來識別潛在問題。建議結合現場專業判斷進行最終確認和處理。
                </div>
            `;

            document.getElementById('resultContent').innerHTML = resultHTML;
            document.getElementById('resultSection').style.display = 'block';
        }

        // 初始化
        window.addEventListener('load', function() {
            console.log('鋼筋缺失檢查工具 - AI版本已載入');
            
            // 自動設定預設的 API 密鑰
            const presetApiKey = document.getElementById('apiKey').value;
            if (presetApiKey && presetApiKey.startsWith('sk-ant-api03-')) {
                apiKey = presetApiKey;
                showApiStatus('✅ API密鑰已自動載入，可以開始使用AI分析功能', 'success');
            }
            
            updateAnalyzeButton();
        });
    </script>
</body>
</html>
