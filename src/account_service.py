from database import get_db_connection

class AccountService:
    def create_account(self, email, username, password):
        """
        Create a new account with email uniqueness validation.
        
        Args:
            email: User's email address (must be unique)
            username: Desired username
            password: Plain text password (will be hashed)
            
        Returns:
            dict: Created account details
            
        Raises:
            ValueError: If email is already in use or invalid
        """
        # Input validation
        if not email or not email.strip():
            raise ValueError("Email is required")
        
        if not username or not username.strip():
            raise ValueError("Username is required")
        
        if not password or len(password) < 8:
            raise ValueError("Password must be at least 8 characters")
        
        # Normalize email (lowercase, trim)
        normalized_email = email.strip().lower()
        
        # Check for duplicate email BEFORE creation
        with get_db_connection() as conn:
            cursor = conn.cursor()
            
            # Check if email already exists (case-insensitive)
            cursor.execute(
                "SELECT id FROM accounts WHERE LOWER(email) = %s", 
                (normalized_email,)
            )
            existing = cursor.fetchone()
            
            if existing:
                raise ValueError(f"Email '{email}' is already registered")
            
            # Hash password
            hashed_password = self._hash_password(password)
            
            # Create account
            cursor.execute(
                """INSERT INTO accounts (email, username, password_hash, created_at)
                VALUES (%s, %s, %s, NOW())""",
                (normalized_email, username, hashed_password)
            )
            conn.commit()
            account_id = cursor.lastrowid
            
            return {
                'id': account_id,
                'email': normalized_email,
                'username': username
            }
    
    def _hash_password(self, password):
        """Hash password using bcrypt or similar."""
        import hashlib
        import os
        
        salt = os.urandom(32)
        password_hash = hashlib.pbkdf2_hmac(
            'sha256',
            password.encode('utf-8'),
            salt,
            100000
        )
        return f"${salt.hex()}${password_hash.hex()}"


def test_duplicate_email_rejection():
    """Test that duplicate emails are rejected."""
    service = AccountService()
    
    # First registration should succeed
    result1 = service.create_account("test@example.com", "user1", "password123")
    assert result1['email'] == "test@example.com"
    
    # Second registration with same email should fail
    try:
        service.create_account("test@example.com", "user2", "password456")
        assert False, "Should have raised ValueError for duplicate email"
    except ValueError as e:
        assert "already registered" in str(e)
    
    # Case-insensitive check
    try:
        service.create_account("TEST@EXAMPLE.COM", "user3", "password789")
        assert False, "Should have raised ValueError for duplicate email (case)"
    except ValueError as e:
        assert "already registered" in str(e)

def test_valid_account_creation():
    """Test that valid account creation works."""
    service = AccountService()
    
    # Unique email should succeed
    result = service.create_account("new@example.com", "newuser", "validpassword")
    assert result['email'] == "new@example.com"
    assert result['username'] == "newuser"
    
    # Different email should also succeed
    result2 = service.create_account("other@example.com", "otheruser", "anotherpassword")
    assert result2['email'] == "other@example.com"
